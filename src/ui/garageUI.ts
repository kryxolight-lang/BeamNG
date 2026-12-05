/**
 * Garage interface: Parts / Tune / Paint / Decals with a searchable tree,
 * show-hide toggles and a subpart highlighter.
 */
import type { VehicleDef } from '../physics/types';
import {
  CATEGORY_LABELS,
  DECALS,
  PAINT_COLORS,
  PAINT_FINISHES,
  PARTS_BY_CATEGORY,
  type GarageSetup,
  type PartCategory,
} from '../vehicles/garage';

export interface GarageCallbacks {
  onChange: () => void;
  onTest: () => void;
  onSave: () => void;
  onClose: () => void;
}

const TREE_ICON: Record<string, string> = {
  engine: '⚙',
  transmission: '⚙',
  wheels: '◎',
  tires: '◍',
  spoiler: '⌃',
  bumperF: '▤',
  bumperR: '▤',
  bodyKit: '◱',
  skirt: '▬',
  seats: '⌷',
  steeringWheel: '◍',
  lights: '☀',
  exhaust: '⌇',
  brakes: '⊘',
};

export class GarageUI {
  private treeEl: HTMLElement;
  private panelEl: HTMLElement;
  private searchEl: HTMLInputElement;
  private showHiddenEl: HTMLInputElement;
  private highlightEl: HTMLInputElement;
  private tab: 'parts' | 'tune' | 'paint' | 'decals' = 'parts';
  private selectedCategory: PartCategory = 'engine';

  constructor(
    private setup: GarageSetup,
    private vehicle: VehicleDef,
    private callbacks: GarageCallbacks,
  ) {
    this.treeEl = document.getElementById('garage-tree')!;
    this.panelEl = document.getElementById('garage-panel')!;
    this.searchEl = document.getElementById('garage-search') as HTMLInputElement;
    this.showHiddenEl = document.getElementById('garage-show-hidden') as HTMLInputElement;
    this.highlightEl = document.getElementById('garage-highlight') as HTMLInputElement;

    this.searchEl.addEventListener('input', () => this.renderTree());
    this.showHiddenEl.addEventListener('change', () => this.renderTree());
    this.highlightEl.addEventListener('change', () => this.renderTree());

    for (const btn of Array.from(document.querySelectorAll('.garage-tabs .tab'))) {
      btn.addEventListener('click', () => {
        for (const b of Array.from(document.querySelectorAll('.garage-tabs .tab'))) {
          b.classList.remove('active');
        }
        btn.classList.add('active');
        this.tab = (btn as HTMLElement).dataset.tab as typeof this.tab;
        this.renderPanel();
        this.renderTree();
      });
    }

    for (const btn of Array.from(
      document.querySelectorAll('.garage-actions [data-action]'),
    )) {
      btn.addEventListener('click', () => {
        const action = (btn as HTMLElement).dataset.action;
        if (action === 'garage-test') this.callbacks.onTest();
        if (action === 'garage-save') this.callbacks.onSave();
        if (action === 'garage-close') this.callbacks.onClose();
      });
    }

    this.renderTree();
    this.renderPanel();
  }

  setVehicle(vehicle: VehicleDef, setup: GarageSetup) {
    this.vehicle = vehicle;
    this.setup = setup;
    this.renderTree();
    this.renderPanel();
  }

  get highlighted(): boolean {
    return this.highlightEl.checked;
  }

  private renderTree() {
    const query = this.searchEl.value.trim().toLowerCase();
    this.treeEl.innerHTML = '';
    const categories = Object.keys(PARTS_BY_CATEGORY) as PartCategory[];

    const showHidden = this.showHiddenEl.checked;
    for (const cat of categories) {
      const parts = PARTS_BY_CATEGORY[cat];
      const matching = parts.filter(
        (p) =>
          (showHidden || !this.setup.hiddenParts.includes(p.id)) &&
          (!query ||
            p.name.toLowerCase().includes(query) ||
            p.description.toLowerCase().includes(query) ||
            cat.includes(query)),
      );
      if (matching.length === 0) continue;

      const head = document.createElement('div');
      head.className = 'tree-node';
      head.innerHTML = `<span>${TREE_ICON[cat] ?? '•'} ${CATEGORY_LABELS[cat]}</span><span class="cat">${matching.length}</span>`;
      head.addEventListener('click', () => {
        this.selectedCategory = cat;
        this.renderTree();
        this.renderPanel();
      });
      if (cat === this.selectedCategory) head.classList.add('selected');
      this.treeEl.append(head);

      if (cat !== this.selectedCategory && query) continue;

      for (const part of matching) {
        const installed = this.setup.parts[cat] === part.id;
        const hidden = this.setup.hiddenParts.includes(part.id);
        const node = document.createElement('div');
        node.className = 'tree-node';
        if (hidden) node.classList.add('hidden-part');
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = part.name;
        const eye = document.createElement('span');
        eye.className = 'eye';
        eye.textContent = hidden ? '🚫' : installed ? '👁' : '·';
        eye.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const idx = this.setup.hiddenParts.indexOf(part.id);
          if (idx >= 0) this.setup.hiddenParts.splice(idx, 1);
          else this.setup.hiddenParts.push(part.id);
          this.renderTree();
          this.callbacks.onChange();
        });
        node.append(name, eye);
        node.addEventListener('click', () => {
          this.selectedCategory = cat;
          this.setup.parts[cat] = part.id;
          this.renderTree();
          this.renderPanel();
          this.callbacks.onChange();
        });
        if (installed) node.classList.add('selected');
        this.treeEl.append(node);
      }
    }
  }

  private renderPanel() {
    this.panelEl.innerHTML = '';
    switch (this.tab) {
      case 'parts':
        this.renderParts();
        break;
      case 'tune':
        this.renderTune();
        break;
      case 'paint':
        this.renderPaint();
        break;
      case 'decals':
        this.renderDecals();
        break;
    }
  }

  private renderParts() {
    const cat = this.selectedCategory;
    const list = PARTS_BY_CATEGORY[cat] ?? [];
    const title = document.createElement('h3');
    title.textContent = CATEGORY_LABELS[cat];
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = `Select a part to fit it to your ${this.vehicle.name}.`;
    this.panelEl.append(title, hint);

    const grid = document.createElement('div');
    grid.className = 'part-grid';
    for (const part of list) {
      const card = document.createElement('div');
      card.className = 'part-card';
      if (this.setup.parts[cat] === part.id) card.classList.add('selected');
      const name = document.createElement('div');
      name.className = 'pc-name';
      name.textContent = part.name;
      const desc = document.createElement('div');
      desc.className = 'pc-desc';
      desc.textContent = part.description;
      card.append(name, desc);
      const effects: string[] = [];
      const e = part.effects;
      if (e.torque) effects.push(`torque ${e.torque > 1 ? '+' : ''}${Math.round(e.torque * 100 - 100)}%`);
      if (e.power) effects.push(`power ${e.power > 1 ? '+' : ''}${Math.round(e.power * 100 - 100)}%`);
      if (e.grip) effects.push(`grip ${e.grip > 0 ? '+' : ''}${Math.round(e.grip * 100)}%`);
      if (e.mass) effects.push(`mass ${e.mass > 0 ? '+' : ''}${e.mass}kg`);
      if (e.downforce) effects.push(`downforce +${e.downforce}`);
      if (e.brake) effects.push(`braking +${Math.round(e.brake * 100)}%`);
      if (effects.length) {
        const tag = document.createElement('div');
        tag.className = 'pc-tag';
        tag.textContent = effects.join(' · ');
        card.append(tag);
      }
      card.addEventListener('click', () => {
        this.setup.parts[cat] = part.id;
        this.renderTree();
        this.renderPanel();
        this.callbacks.onChange();
      });
      grid.append(card);
    }
    this.panelEl.append(grid);
  }

  private renderTune() {
    const title = document.createElement('h3');
    title.textContent = 'Tuning';
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = 'Fine tune the chassis, drivetrain and brakes.';
    this.panelEl.append(title, hint);

    const grid = document.createElement('div');
    grid.className = 'settings-grid';

    const slider = (
      label: string,
      key: keyof GarageSetup['tune'],
      min: number,
      max: number,
      step: number,
      format: (v: number) => string,
    ) => {
      const wrap = document.createElement('div');
      wrap.className = 'setting';
      const lab = document.createElement('label');
      lab.textContent = label;
      const row = document.createElement('div');
      row.className = 'row';
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(this.setup.tune[key]);
      const val = document.createElement('span');
      val.className = 'value';
      val.textContent = format(Number(this.setup.tune[key]));
      input.addEventListener('input', () => {
        const v = Number(input.value);
        (this.setup.tune[key] as number) = v;
        val.textContent = format(v);
        this.callbacks.onChange();
      });
      row.append(input, val);
      wrap.append(lab, row);
      grid.append(wrap);
    };

    slider('Tyre pressure (bar)', 'tirePressure', 1.2, 3.4, 0.05, (v) => `${v.toFixed(2)} bar`);
    slider('Suspension stiffness', 'suspensionStiffness', 0.5, 2, 0.05, (v) => `${v.toFixed(2)}x`);
    slider('Ride height (cm)', 'rideHeight', -6, 6, 0.5, (v) => `${v.toFixed(1)} cm`);
    slider('Camber (°)', 'camber', -6, 0, 0.1, (v) => `${v.toFixed(1)}°`);
    slider('Toe (°)', 'toe', -1, 1, 0.05, (v) => `${v.toFixed(2)}°`);
    slider('Gear spacing', 'gearSpacing', 0.6, 1.6, 0.05, (v) => `${v.toFixed(2)}x`);
    slider('Final drive', 'finalDrive', 0.7, 1.4, 0.01, (v) => `${v.toFixed(2)}x`);
    slider('Brake bias (front)', 'brakeBias', 0.35, 0.85, 0.01, (v) => `${(v * 100).toFixed(0)}%`);
    slider('Diff lock', 'diffLock', 0, 1, 0.05, (v) => `${(v * 100).toFixed(0)}%`);
    slider('Turbo boost', 'turboBoost', 0.5, 1.8, 0.05, (v) => `${v.toFixed(2)}x`);
    slider('Turbo size', 'turboSize', 0.7, 1.6, 0.05, (v) => `${v.toFixed(2)}x`);
    slider('Downforce', 'downforce', 0, 2.5, 0.05, (v) => `${v.toFixed(2)}x`);
    this.panelEl.append(grid);
  }

  private renderPaint() {
    const title = document.createElement('h3');
    title.textContent = 'Paint';
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = 'Base colour, finish and extra layers.';
    this.panelEl.append(title, hint);

    const swatches = document.createElement('div');
    swatches.className = 'swatches';
    for (const color of PAINT_COLORS) {
      const sw = document.createElement('div');
      sw.className = 'swatch';
      sw.style.background = color;
      if (this.setup.paint[0]?.color === color) sw.classList.add('selected');
      sw.addEventListener('click', () => {
        this.setup.paint[0] = { ...this.setup.paint[0], color };
        this.renderPaint();
        this.callbacks.onChange();
      });
      swatches.append(sw);
    }
    this.panelEl.append(swatches);

    const finishRow = document.createElement('div');
    finishRow.className = 'finish-row';
    for (const finish of PAINT_FINISHES) {
      const chip = document.createElement('button');
      chip.className = `finish-chip${this.setup.paint[0]?.finish === finish ? ' active' : ''}`;
      chip.textContent = finish[0].toUpperCase() + finish.slice(1);
      chip.addEventListener('click', () => {
        this.setup.paint[0] = { ...this.setup.paint[0], finish };
        this.renderPaint();
        this.callbacks.onChange();
      });
      finishRow.append(chip);
    }
    this.panelEl.append(finishRow);

    const addLayer = document.createElement('button');
    addLayer.className = 'menu-btn';
    addLayer.textContent = '+ Add paint layer';
    addLayer.addEventListener('click', () => {
      this.setup.paint.push({ color: PAINT_COLORS[this.setup.paint.length % PAINT_COLORS.length], finish: 'gloss' });
      this.renderPaint();
      this.callbacks.onChange();
    });
    this.panelEl.append(addLayer);

    const list = document.createElement('div');
    list.className = 'part-grid';
    list.style.marginTop = '14px';
    this.setup.paint.forEach((layer, i) => {
      const card = document.createElement('div');
      card.className = 'part-card';
      card.innerHTML = `<div class="pc-name">Layer ${i + 1}</div><div class="pc-desc">${layer.color} · ${layer.finish}</div>`;
      const bar = document.createElement('div');
      bar.style.height = '14px';
      bar.style.borderRadius = '6px';
      bar.style.background = layer.color;
      bar.style.marginTop = '6px';
      card.append(bar);
      if (i > 0) {
        const remove = document.createElement('button');
        remove.className = 'pc-tag';
        remove.style.background = 'none';
        remove.style.border = 'none';
        remove.style.cursor = 'pointer';
        remove.textContent = 'remove';
        remove.addEventListener('click', () => {
          this.setup.paint.splice(i, 1);
          this.renderPaint();
          this.callbacks.onChange();
        });
        card.append(remove);
      }
      list.append(card);
    });
    this.panelEl.append(list);
  }

  private renderDecals() {
    const title = document.createElement('h3');
    title.textContent = 'Decals &amp; Plates';
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = 'Sponsor stickers, racing stripes and your licence plate.';
    this.panelEl.append(title, hint);

    const grid = document.createElement('div');
    grid.className = 'decal-grid';
    for (const decal of DECALS) {
      const card = document.createElement('div');
      card.className = 'decal-card';
      const canvas = document.createElement('canvas');
      canvas.width = 200;
      canvas.height = 100;
      const ctx = canvas.getContext('2d')!;
      const styles: [string, string, string][] = [
        ['#111318', '#ff5a1f', 'APEX'],
        ['#0d3b66', '#ffd23f', 'VOLT'],
        ['#f2f2f2', '#d81e5b', 'NOVA'],
        ['#121212', '#00e676', 'TURBO'],
        ['#1b1b1b', '#ffffff', 'FORGE'],
        ['#fff3e0', '#e65100', 'RALLY'],
      ];
      const st = styles[decal.texture % styles.length];
      ctx.fillStyle = st[0];
      ctx.fillRect(0, 0, 200, 100);
      ctx.fillStyle = st[1];
      ctx.font = 'bold 44px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(st[2], 100, 46);
      ctx.fillRect(18, 80, 164, 7);
      const name = document.createElement('div');
      name.className = 'pc-name';
      name.textContent = decal.name;
      card.append(canvas, name);
      const installed = this.setup.decals.find((d) => d.id === decal.id);
      if (installed) card.classList.add('selected');
      card.addEventListener('click', () => {
        if (installed) {
          this.setup.decals = this.setup.decals.filter((d) => d.id !== decal.id);
        } else {
          this.setup.decals.push({ id: decal.id, side: 'door', scale: 1 });
        }
        this.renderDecals();
        this.callbacks.onChange();
      });
      grid.append(card);
    }
    this.panelEl.append(grid);

    const plateWrap = document.createElement('div');
    plateWrap.className = 'setting';
    plateWrap.style.marginTop = '20px';
    const lab = document.createElement('label');
    lab.textContent = 'Licence plate';
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 8;
    input.value = this.setup.plate;
    input.addEventListener('input', () => {
      this.setup.plate = input.value.toUpperCase();
      this.callbacks.onChange();
    });
    plateWrap.append(lab, input);
    this.panelEl.append(plateWrap);
  }
}

