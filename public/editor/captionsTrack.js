// Caption track: one block per caption, moved and trimmed between its neighbours.
export function mountCaptionsTrack({ store, timeline, duration, minLength, select, retime, remove, edit }) {
  let activeId = null;

  const track = timeline.addTrack({ id: 'captions', label: 'Captions', order: 6, height: 36, keys: ['captions', 'selection'], render });
  track.row.classList.add('tl-row--captions');
  track.el.addEventListener('dblclick', (event) => {
    if (event.target.closest('.tl-block')) edit();
  });

  function render(lane, vp) {
    const { captions, selection } = store.get();
    const segments = captions.segments;
    const index = new Map(segments.map((s, i) => [s.id, i]));
    timeline.blocks(
      lane,
      segments.filter((s) => s.end >= vp.start - 1 && s.start <= vp.end + 1),
      {
        getStart: (s) => s.start,
        getEnd: (s) => s.end,
        label: (s) => s.text,
        className: (s) => `tl-block--caption${s.id === activeId ? ' is-active' : ''}${s.style ? ' has-style' : ''}`,
        selectedId: selection?.type === 'caption' ? selection.id : null,
        minDuration: minLength,
        bounds: (s) => {
          const i = index.get(s.id);
          return { min: segments[i - 1]?.end ?? 0, max: segments[i + 1]?.start ?? duration };
        },
        onSelect: (id) => {
          if (store.get().selection?.id !== id) select(id);
        },
        onMove: (id, start, end, { done }) => retime(id, start, end, { history: done }),
        onDelete: remove,
      }
    );
  }

  return {
    setActive(id) {
      activeId = id;
      track.refresh();
    },
  };
}
