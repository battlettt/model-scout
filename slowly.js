/* Marcel Slowly project kit, v1. One file, no dependencies, no network requests.
   Canonical copy: battlettt.github.io/kit/slowly.js. Projects vendor a copy, so they work offline.

   Three pieces, the same in every project:
     <slowly-plate project="brownout" mark="Selected 04" proof="25,500 crashes, 0 lost writes"
                   source="https://github.com/battlettt/brownout" rev="2026-12-24"></slowly-plate>
     <slowly-break>Pull the plug</slowly-break>      fires "slowly-break" (bubbles) when pressed; B does the same
     <slowly-tag kind="live|recorded|simulated"></slowly-tag>

   State is shared through one call:
     Slowly.state('idle' | 'broken' | 'held', 'short sentence for screen readers')
   The plate is cracked and slipped along its fault line while the system is broken, and closes when it held. */
(function () {
  'use strict';
  if (window.Slowly) return;
  var RED = '#b8381c', RED_D = '#ee7a5c';
  var base = ':host{--s-paper:#f6f5f1;--s-ink:#141413;--s-ink2:#5d5b54;--s-rule:#141413;--s-red:' + RED + ';' +
    '--s-serif:Gelasio,Georgia,"Times New Roman",serif;--s-mono:ui-monospace,"Cascadia Mono",Menlo,Consolas,monospace;' +
    'box-sizing:border-box}:host([hidden]){display:none!important}*{box-sizing:border-box}';
  var dark = '--s-paper:#171716;--s-ink:#ecebe6;--s-ink2:#a5a299;--s-rule:#8a887f;--s-red:' + RED_D + ';';
  var theme = '@media (prefers-color-scheme:dark){:host(:not([theme=light])){' + dark + '}}:host([theme=dark]){' + dark + '}';
  var plates = new Set(), breaks = new Set(), current = 'idle', live;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function https(u, d) { return /^https:\/\//.test(u || '') ? u : d; }
  function define(name, cls) { if (!customElements.get(name)) customElements.define(name, cls); }

  /* The fault runs top to bottom through every plate at the same angle. It is the signature. */
  var L = 'polygon(0 0,63% 0,60.5% 31%,64.5% 47%,58% 72%,60% 100%,0 100%)';
  var R = 'polygon(63% 0,100% 0,100% 100%,60% 100%,58% 72%,64.5% 47%,60.5% 31%)';

  class Plate extends HTMLElement {
    static get observedAttributes() { return ['project', 'mark', 'proof', 'source', 'rev', 'home', 'data-state']; }
    constructor() { super(); this.attachShadow({ mode: 'open' }); }
    connectedCallback() { plates.add(this); this.dataset.state = current; this.draw(); }
    disconnectedCallback() { plates.delete(this); }
    attributeChangedCallback(n) { if (n !== 'data-state' && this.isConnected) this.draw(); }
    face(copy) {
      var a = this.getAttribute.bind(this), t = copy ? ' tabindex="-1"' : '';
      return '<div class="face ' + (copy ? 'r" aria-hidden="true"' : 'l"') + '>' +
        '<a class="name" href="' + esc(https(a('home'), 'https://battlettt.github.io/')) + '"' + t + '>Marcel <i>Slowly</i></a>' +
        '<span class="cell mk"><b>' + esc(a('mark') || 'Project') + '</b></span>' +
        '<span class="cell pr">' + esc(a('project')) + '</span>' +
        '<span class="cell rv">' + esc(a('rev')) + '</span>' +
        '<span class="cell pf">' + esc(a('proof')) + '</span>' +
        '<a class="cell so" href="' + esc(https(a('source'), 'https://github.com/battlettt')) + '"' + t + '>Source</a></div>';
    }
    draw() {
      this.shadowRoot.innerHTML = '<style>' + base + theme +
        ':host{display:block;width:min(100%,23rem);font:400 .75rem/1.35 var(--s-mono);color:var(--s-ink)}' +
        '.p{display:grid;padding:0 4px 6px 0}' +
        '.face{grid-area:1/1;display:grid;grid-template-columns:1fr 1fr 7rem;background:var(--s-paper);border:1.5px solid var(--s-rule);transition:transform .5s cubic-bezier(.16,1,.3,1)}' +
        '.l{clip-path:' + L + '}.r{clip-path:' + R + ';transform:translate(3px,5px)}' +
        ':host([data-state=broken]) .r{transform:translate(7px,11px) rotate(1.1deg);transition-duration:.12s}' +
        ':host([data-state=held]) .r{transform:none}' +
        '.name{grid-column:1/3;padding:.45rem .7rem;font:500 1.25rem/1.15 var(--s-serif);letter-spacing:-.01em;color:inherit;text-decoration:none}.name i{color:var(--s-red)}' +
        '.cell{padding:.4rem .7rem;border-top:1px solid var(--s-rule);overflow-wrap:anywhere}' +
        '.mk{border-top:0;border-left:1px solid var(--s-rule);display:grid;align-content:center;color:var(--s-red)}.mk b{font-weight:600}' +
        '.pr{grid-column:1/3}.rv{white-space:nowrap;border-left:1px solid var(--s-rule);color:var(--s-ink2)}' +
        '.pf{grid-column:1/3;padding-right:2.4rem}.so{border-left:1px solid var(--s-rule);color:inherit}' +
        'a:hover{text-decoration:underline;text-underline-offset:3px}a:focus-visible{outline:2px solid var(--s-red);outline-offset:-3px}' +
        '@media (prefers-reduced-motion:reduce){.face{transition:none}}@media print{.r{transform:none}}' +
        '</style><div class="p" role="group" aria-label="Maker\'s plate">' + this.face(false) + this.face(true) + '</div>';
    }
  }

  class Break extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' }).innerHTML = '<style>' + base + theme +
        ':host{display:inline-block}' +
        'button{position:relative;display:grid;min-height:2.75rem;padding:0;border:0;background:none;color:#fff;font:600 1rem/1.2 var(--s-serif);font-style:italic;cursor:pointer;touch-action:manipulation}' +
        'span{grid-area:1/1;display:grid;place-items:center;padding:.65rem 1.35rem;background:' + RED + ';transition:transform .28s cubic-bezier(.16,1,.3,1)}' +
        '.l{clip-path:' + L + '}.r{clip-path:' + R + ';transform:translate(1.5px,2px)}' +
        'button:hover .r{transform:translate(3px,5px)}button:active .r,:host([data-state=broken]) .r{transform:translate(6px,9px) rotate(1.5deg);transition-duration:.08s}' +
        ':host([data-state=held]) .r{transform:none}' +
        'button:focus-visible{outline:2px solid var(--s-red);outline-offset:5px}button:disabled{opacity:.5;cursor:not-allowed}' +
        '@media (prefers-reduced-motion:reduce){span{transition:none}}' +
        '</style><button type="button"><span class="l"><slot>Break it</slot></span><span class="r" aria-hidden="true"></span></button>';
      this.btn = this.shadowRoot.querySelector('button');
      this.btn.addEventListener('click', this.fire.bind(this));
    }
    static get observedAttributes() { return ['disabled']; }
    attributeChangedCallback() { this.btn.disabled = this.hasAttribute('disabled'); }
    connectedCallback() {
      var self = this; breaks.add(this); this.dataset.state = current;
      this.mirror(); this.mo = new MutationObserver(function () { self.mirror(); });
      this.mo.observe(this, { childList: true, characterData: true, subtree: true });
    }
    disconnectedCallback() { breaks.delete(this); this.mo.disconnect(); }
    mirror() { this.shadowRoot.querySelector('.r').textContent = this.textContent.trim() || 'Break it'; }
    fire() { if (!this.btn.disabled) this.dispatchEvent(new CustomEvent('slowly-break', { bubbles: true, composed: true })); }
    focus(o) { this.btn.focus(o); }
  }

  var KIND = {
    live: ['Live', 'Computed in this page by the real engine'],
    recorded: ['Recorded', 'Real output saved from an earlier run'],
    simulated: ['Simulated', 'Made by a model, not measured']
  };
  class Tag extends HTMLElement {
    static get observedAttributes() { return ['kind']; }
    constructor() { super(); this.attachShadow({ mode: 'open' }); }
    connectedCallback() { this.draw(); }
    attributeChangedCallback() { if (this.isConnected) this.draw(); }
    draw() {
      var k = KIND[this.getAttribute('kind')] ? this.getAttribute('kind') : 'recorded';
      this.title = KIND[k][1];
      this.shadowRoot.innerHTML = '<style>' + base +
        ':host{display:inline-flex;vertical-align:middle;font:600 .75rem/1 var(--s-mono);color:inherit}' +
        'span{display:inline-flex;align-items:center;gap:.4rem}i{width:.6rem;height:.6rem;border:1.5px solid currentColor}' +
        '.live i{background:currentColor}.recorded i{background:linear-gradient(135deg,currentColor 50%,transparent 50%)}' +
        '</style><span class="' + k + '"><i></i>' + KIND[k][0] + '</span>';
    }
  }

  window.Slowly = {
    version: 1,
    get current() { return current; },
    state: function (s, say) {
      if (s !== 'idle' && s !== 'broken' && s !== 'held') throw new Error('Slowly.state: idle, broken or held');
      current = s;
      plates.forEach(function (p) { p.dataset.state = s; });
      breaks.forEach(function (b) { b.dataset.state = s; });
      if (say) {
        if (!live) {
          live = document.createElement('div'); live.setAttribute('role', 'status');
          live.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap';
          document.body.appendChild(live);
        }
        live.textContent = say;
      }
      document.dispatchEvent(new CustomEvent('slowly-state', { detail: { state: s } }));
    }
  };
  define('slowly-plate', Plate); define('slowly-break', Break); define('slowly-tag', Tag);

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'b' && e.key !== 'B') return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.isComposing) return;
    var t = e.composedPath()[0];
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (document.querySelector('dialog[open]')) return;
    breaks.forEach(function (b) { if (b.hasAttribute('primary') || breaks.size === 1) b.fire(); });
  });
})();
