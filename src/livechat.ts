import { createReadStream } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { type PeakRegion, findPeaks } from './heatmap';
import { diskCached, makeTempDir } from './shared';
import type { HeatmapPoint } from './youtube';
import { ClipError, runYtDlp } from './ytdlp';

// Chat reacts a few seconds after the moment it reacts to.
const CHAT_DELAY = 6;
const MARKERS = 100;
const EDGE = 3;
const FUNNY = /😂|🤣|💀|\blo+l\b|\blmf?ao+\b|\bha(ha)+\b|\bkekw\b|\blul\b|\bxd+\b/i;
const HYPE = /🔥|😱|\bpog(gers|champ)?\b|\bomg\b|\bclip (it|that)\b|\bw+\b|\binsane\b|\bno way\b/i;

export interface ChatActivity {
  // Messages per stretch, shaped like YouTube's Most Replayed markers (0..1).
  heatmap: HeatmapPoint[];
  peaks: PeakRegion[];
  messages: number;
  // Moments where chat laughed or cheered: time and how many messages said so.
  reactions: { time: number; count: number; label: 'funny' | 'wow' }[];
}

// Streams keep their chat as a "live_chat" subtitle track: one JSON action per line with the
// message's offset into the video.
export function chatActivity(videoId: string, duration: number): Promise<ChatActivity> {
  return diskCached('livechat', videoId, Infinity, async () => {
    const dir = await makeTempDir('livechat');
    try {
      await runYtDlp(['--skip-download', '--write-subs', '--sub-langs', 'live_chat', '-o', path.join(dir, 'chat'), `https://www.youtube.com/watch?v=${videoId}`], {
        timeoutMs: 20 * 60_000,
      });
      const file = (await readdir(dir)).find((f) => f.endsWith('.live_chat.json'));
      if (!file) throw new ClipError('This video has no live chat replay.', 404);

      const perSecond = new Float64Array(Math.ceil(duration) + 1);
      const funny = new Map<number, number>();
      const wow = new Map<number, number>();
      let messages = 0;
      for await (const line of createInterface({ input: createReadStream(path.join(dir, file)) })) {
        let action;
        try {
          action = JSON.parse(line)?.replayChatItemAction;
        } catch {
          continue;
        }
        const offset = Number(action?.videoOffsetTimeMsec);
        if (!Number.isFinite(offset)) continue;
        for (const item of action.actions ?? []) {
          const message = item?.addChatItemAction?.item?.liveChatTextMessageRenderer?.message;
          if (!message) continue;
          const text = (message.runs ?? []).map((r: { text?: string; emoji?: { shortcuts?: string[] } }) => r.text ?? r.emoji?.shortcuts?.[0] ?? '').join('');
          const t = Math.max(0, Math.min(duration, offset / 1000 - CHAT_DELAY));
          perSecond[Math.floor(t)]++;
          messages++;
          const second = Math.floor(t);
          if (FUNNY.test(text)) funny.set(second, (funny.get(second) ?? 0) + 1);
          else if (HYPE.test(text)) wow.set(second, (wow.get(second) ?? 0) + 1);
        }
      }
      if (!messages) throw new ClipError('The live chat replay is empty.', 404);

      const span = duration / MARKERS;
      const counts = Array.from({ length: MARKERS }, (_, i) => {
        let n = 0;
        for (let s = Math.floor(i * span); s < Math.floor((i + 1) * span); s++) n += perSecond[s] ?? 0;
        return n;
      });
      // Chat is busiest saying hello and goodbye, and thins out as viewers leave, so a moment is
      // its burst above the chat around it (median of ±8 markers); the opening and closing 3%
      // are left out. A little smoothing keeps one message flood from being a lone spike.
      const median = (values: number[]) => [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)] ?? 0;
      const burst = counts.map((n, i) => (i < EDGE || i >= MARKERS - EDGE ? 0 : Math.max(0, n - median(counts.slice(Math.max(0, i - 8), i + 9)))));
      const smooth = burst.map((_, i) => (2 * burst[i] + (burst[i - 1] ?? burst[i]) + (burst[i + 1] ?? burst[i])) / 4);
      const top = Math.max(1, ...smooth);
      const heatmap = smooth.map((n, i) => ({ startSeconds: i * span, endSeconds: (i + 1) * span, intensity: Math.round((n / top) * 1000) / 1000 }));
      const bursts = (map: Map<number, number>, label: 'funny' | 'wow') =>
        [...map].filter(([, n]) => n >= 3).map(([time, count]) => ({ time, count, label }));
      return { heatmap, peaks: findPeaks(heatmap, 5), messages, reactions: [...bursts(funny, 'funny'), ...bursts(wow, 'wow')].sort((a, b) => a.time - b.time) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
