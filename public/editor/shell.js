const tools = [];
const inspectors = new Map();
const exportHooks = [];
let shell = null;

// icon: inline SVG markup (24×24 viewBox, stroke = currentColor). order: rail position, lower first.
export function registerTool(tool) {
  tools.push({ order: 100, ...tool });
  tools.sort((a, b) => a.order - b.order);
  shell?.renderRail();
  shell?.mountTool(tool.id);
}

export function registerInspector(inspector) {
  inspectors.set(inspector.type, inspector);
  shell?.syncInspector();
}

// fn(body, state) may change the POST /api/export body before it is sent (e.g. merge ASS, add audio).
export function registerExportHook(fn) {
  exportHooks.push(fn);
}

export async function runExportHooks(body, state) {
  for (const fn of exportHooks) await fn(body, state);
  return body;
}

export function mountShell({ layout, rail, panels, inspector, ctx, initialTool }) {
  const toolPanels = new Map();
  const inspectorPanels = new Map();
  let active = initialTool ?? null;

  const empty = document.createElement('div');
  empty.className = 'ed-inspector__empty';
  empty.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4l7 16 2.5-6.5L20 11z" /></svg>
    <p>Select an item to edit</p>
    <span>Click the video in the preview or on the timeline.</span>`;
  inspector.append(empty);

  function renderRail() {
    rail.replaceChildren(
      ...tools.map((tool) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ed-rail__tool';
        button.dataset.tool = tool.id;
        button.setAttribute('aria-pressed', String(tool.id === active));
        button.setAttribute('aria-controls', `tool-${tool.id}`);
        button.innerHTML = `<span class="ed-rail__icon" aria-hidden="true">${tool.icon ?? ''}</span>`;
        const label = document.createElement('span');
        label.className = 'ed-rail__label';
        label.textContent = tool.label;
        button.append(label);
        button.addEventListener('click', () => openTool(tool.id === active ? null : tool.id));
        return button;
      })
    );
  }

  function mountTool(id) {
    const tool = tools.find((t) => t.id === id);
    if (!tool || toolPanels.has(id)) return;
    const panel = document.createElement('section');
    panel.className = 'ed-tool';
    panel.id = `tool-${id}`;
    panel.setAttribute('aria-label', tool.label);
    panel.hidden = id !== active;
    panels.append(panel);
    toolPanels.set(id, panel);
    tool.mount(panel, ctx);
  }

  function openTool(id) {
    active = id && toolPanels.has(id) ? id : null;
    for (const [key, panel] of toolPanels) panel.hidden = key !== active;
    for (const button of rail.children) button.setAttribute('aria-pressed', String(button.dataset.tool === active));
    layout.classList.toggle('is-panel-open', Boolean(active));
  }

  function syncInspector() {
    const type = ctx.store.get().selection?.type ?? null;
    const entry = type && inspectors.get(type);
    if (entry && !inspectorPanels.has(type)) {
      const panel = document.createElement('section');
      panel.className = 'ed-inspector__panel';
      panel.dataset.type = type;
      inspector.append(panel);
      inspectorPanels.set(type, panel);
      entry.mount(panel, ctx);
    }
    for (const [key, panel] of inspectorPanels) panel.hidden = key !== type || !entry;
    empty.hidden = Boolean(entry);
  }

  shell = { renderRail, mountTool, syncInspector };
  renderRail();
  for (const tool of [...tools]) mountTool(tool.id);
  openTool(active);
  syncInspector();
  ctx.store.subscribe((next, prev) => {
    if (next.selection?.type !== prev.selection?.type) syncInspector();
  });

  return { openTool, activeTool: () => active };
}
