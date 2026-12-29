/** Sizes in `px`: `rem` would follow the root of the app, which some set to 10px. */
export const style = `
:host {
  all: initial;
  display: block;
  height: 100%;
}
* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}
.p {
  --paper: #111110;
  --ink: #ededea;
  --label: #a3a39e;
  --rule: #ffffff24;
  --plate: #1c1c1b;
  --edge: #ffffff1a;
  --steel: linear-gradient(180deg, #3b3b39, #262624);
  --band: linear-gradient(90deg, #0009 0%, #0002 16%, #fff3 36%, #fff0 62%, #0008 100%), #464643;
  --lip: #ffffff38;
  --off: #0f0f0e;
  --axle: linear-gradient(90deg, #232322, #62625e 38%, #232322);
  --key: linear-gradient(180deg, #3f3f3d, #2c2c2a);
  --keyedge: #050505;
  --amber: #ffcf4d;
  --say: #f2ba1c;
  --bad: #ff8a7b;
  --well: linear-gradient(180deg, #161615, #1f1f1d);
  --grid: #ffffff0a;
  container-type: inline-size;
  height: 100%;
  color: var(--ink);
  background: linear-gradient(var(--grid) 1px, transparent 1px) 0 0/24px 24px, linear-gradient(90deg, var(--grid) 1px, transparent 1px) 0 0/24px 24px, var(--paper);
  font: 15px/1.5 "Inter Tight", Inter, -apple-system, system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}
.w {
  height: 100%;
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
}
.p[data-theme=light] {
  --paper: #ededea;
  --ink: #111;
  --label: #5e5e5a;
  --rule: #00000024;
  --plate: #f6f6f3;
  --edge: #00000014;
  --steel: linear-gradient(180deg, #ecece9, #d3d3cf);
  --band: linear-gradient(90deg, #0006 0%, #0001 16%, #fff9 36%, #fff0 62%, #0005 100%), #cfcfca;
  --lip: #fffc;
  --off: #6f6f6a;
  --axle: linear-gradient(90deg, #8f8f8a, #f1f1ee 38%, #8f8f8a);
  --key: linear-gradient(180deg, #fafaf8, #e3e3df);
  --keyedge: #a3a39e;
  --say: #7d5400;
  --bad: #b3261e;
  --well: linear-gradient(180deg, #c2c2be, #dadad6);
  --grid: #0000000a;
}
button, input, textarea {
  font: inherit;
  color: inherit;
}
button {
  border: 0;
  background: none;
  cursor: pointer;
  text-align: start;
}
:focus-visible {
  outline: 2px solid var(--say);
  outline-offset: 2px;
  border-radius: 6px;
}
.mono {
  font-family: ui-monospace, "JetBrains Mono", Menlo, monospace;
}
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 32px;
  padding: 10px 20px 9px;
  border-bottom: 1px solid var(--rule);
}
.answer {
  font-size: 24px;
  font-weight: 800;
  letter-spacing: -.045em;
  line-height: 1.05;
}
.answer span {
  color: var(--label);
}
.answer b {
  font-weight: 800;
}
.answer .no {
  color: var(--bad);
}
.answer .wait {
  color: var(--say);
}
.sub {
  margin-top: 2px;
  color: var(--label);
  font-size: 14px;
}
.try {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 14px;
  color: var(--label);
}
.try {
  border: 0;
}
.try legend {
  float: left;
  margin-right: 12px;
  padding: 8px 0;
}
.switch {
  display: grid;
  grid-auto-flow: column;
  padding: 3px;
  border-radius: 11px;
  background: var(--well);
  box-shadow: inset 0 2px 5px #0006, 0 1px 0 var(--edge);
}
.switch label {
  position: relative;
  padding: 5px 12px;
  border-radius: 8px;
  font-weight: 600;
  cursor: pointer;
  color: var(--ink);
}
.switch input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}
.switch label:has(:checked) {
  background: var(--key);
  box-shadow: inset 0 1px 0 var(--lip), 0 1px 3px #0007;
}
.switch label:has(:checked)[data-bad] {
  color: var(--bad);
}
.switch label:has(:focus-visible) {
  outline: 2px solid var(--say);
  outline-offset: 1px;
}
.stores {
  display: grid;
  grid-template-columns: 304px minmax(0, 1fr);
  min-height: 0;
}
.stores > * {
  overflow: auto;
  min-height: 0;
  scrollbar-width: thin;
}
.list {
  position: relative;
  padding: 12px 12px 12px 20px;
  border-inline-end: 1px solid var(--rule);
}
.axle {
  position: relative;
  list-style: none;
}
.axle::before {
  content: "";
  position: absolute;
  inset: 0 auto 0 calc(44px - 4px);
  width: 8px;
  border-radius: 4px;
  background: var(--axle);
}
.row {
  position: relative;
  display: grid;
  grid-template-columns: 88px 1fr;
  align-items: center;
  gap: 16px;
  width: 100%;
  padding: 7px 0;
}
.row strong {
  display: block;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -.02em;
  overflow-wrap: anywhere;
  line-height: 1.25;
}
.row small {
  font-size: 13px;
  color: var(--label);
}
.row small.bad {
  color: var(--bad);
}
.row small.wait {
  color: var(--say);
}
.row[aria-selected=true] .ring {
  outline: 2px solid var(--say);
  outline-offset: 3px;
}
.row:hover strong {
  text-decoration: underline;
  text-decoration-color: var(--label);
  text-underline-offset: .2em;
}
.ring {
  display: grid;
  grid-template-columns: repeat(8, 6px);
  place-content: center;
  gap: 3px 4px;
  height: 44px;
  border-radius: 5px;
  background: var(--band);
  box-shadow: inset 0 1px 0 var(--lip), inset 0 -2px 0 #0004, 0 8px 10px -8px #000a;
}
.ring i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--off);
  box-shadow: inset 0 1px 2px #0009;
  transition: background .24s, box-shadow .24s;
}
.ring .on {
  background: var(--amber);
  box-shadow: 0 0 6px #eba900, 0 0 0 1px #eba90066;
}
.waiting .ring .on {
  background: transparent;
  box-shadow: inset 0 0 0 1.5px var(--amber);
}
.failed .ring .on {
  background: var(--off);
  box-shadow: inset 0 0 0 1.5px #ff6b5c;
}
.one {
  padding: 16px 20px 20px;
}
.top {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 8px 10px;
}
.top > div {
  flex: 1 1 240px;
}
.name {
  font-size: 20px;
  font-weight: 800;
  letter-spacing: -.035em;
  line-height: 1.2;
  overflow-wrap: anywhere;
}
.top p {
  color: var(--label);
  font-size: 14px;
  max-width: 544px;
  text-wrap: pretty;
}
.top p.bad {
  color: var(--bad);
}
.key {
  min-height: 32px;
  padding: 5px 13px;
  border-radius: 9px;
  background: var(--key);
  box-shadow: inset 0 1px 0 var(--lip), 0 2px 0 var(--keyedge);
  font-size: 14px;
  font-weight: 650;
  transition: transform 90ms;
}
.key:active {
  transform: translateY(2px);
  box-shadow: inset 0 1px 0 var(--lip);
}
.key:disabled {
  opacity: .45;
  cursor: default;
}
.tree {
  margin-top: 14px;
  padding: 10px 8px;
  border-radius: 14px;
  background: var(--plate);
  box-shadow: inset 0 0 0 1px var(--edge);
  font-size: 14px;
  line-height: 1.5;
}
.leaf {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 10px;
  padding: 2px 8px 2px calc(8px + var(--d) * 18px);
  border-radius: 6px;
}
.leaf.off {
  background: color-mix(in srgb, var(--say) 13%, transparent);
}
.leaf > span:first-child {
  color: var(--label);
}
.val {
  padding: 0 4px;
  border-radius: 4px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
button.val:hover {
  background: color-mix(in srgb, var(--ink) 10%, transparent);
}
.old {
  color: var(--label);
  text-decoration: line-through;
  text-decoration-thickness: 1px;
}
.why {
  font-size: 13px;
  color: var(--say);
  font-family: "Inter Tight", Inter, system-ui, sans-serif;
}
.leaf input {
  width: 224px;
  max-width: 60cqi;
  padding: 1px 6px;
  border: 0;
  border-radius: 6px;
  background: var(--paper);
  box-shadow: inset 0 0 0 2px var(--say);
}
.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 24px;
  margin-top: 12px;
  color: var(--label);
  font-size: 13px;
}
.log {
  position: relative;
  border-top: 1px solid var(--rule);
  background: var(--steel);
  box-shadow: inset 0 1px 0 var(--lip);
  font-size: 13px;
}
.log summary {
  display: flex;
  gap: 12px;
  padding: 7px 20px;
  cursor: pointer;
  list-style: none;
}
.log summary::-webkit-details-marker {
  display: none;
}
.log summary::after {
  content: "All that happened";
  margin-inline-start: auto;
  font-weight: 650;
}
.log details[open] summary::after {
  content: "Close";
}
.log ol {
  list-style: none;
  max-height: 144px;
  overflow: auto;
  padding: 0 20px 8px;
}
.log li {
  padding: 2px 0;
}
.log time {
  opacity: .75;
}
.log .bad {
  color: var(--bad);
}
.more {
  margin: 6px 8px 2px;
  color: var(--say);
  font-weight: 600;
}
.quiet {
  font-size: 13px;
  color: var(--label);
}
.group {
  font-weight: 400;
}
.by-hand {
  width: 100%;
  height: 128px;
  margin-top: 12px;
  padding: 8px;
  border: 0;
  border-radius: 8px;
  background: var(--plate);
  box-shadow: inset 0 0 0 2px var(--say);
}
.nobody {
  max-width: 544px;
  padding: 24px 20px;
  color: var(--label);
}
.nobody strong {
  display: block;
  margin-bottom: 4px;
  color: var(--ink);
  font-size: 18px;
}
.toast {
  position: absolute;
  inset: auto auto calc(100% + 12px) 50%;
  translate: -50%;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 7px 7px 7px 16px;
  border-radius: 12px;
  background: var(--ink);
  color: var(--paper);
  font-weight: 600;
  font-size: 14px;
  white-space: nowrap;
  box-shadow: 0 12px 30px -10px #000;
}
.toast button {
  padding: 4px 12px;
  border-radius: 7px;
  background: var(--amber);
  color: #111;
  font-weight: 700;
}
@container(max-width:736px) {
  .w {
    display: block;
    overflow: auto;
    height: 100%;
  }
  .stores {
    display: block;
  }
  .stores > * {
    overflow: visible;
  }
  .list {
    border: 0;
    border-bottom: 1px solid var(--rule);
  }
  .answer {
    font-size: 22px;
  }
  .try legend {
    float: none;
    padding: 0 0 4px;
  }
  .try {
    display: block;
  }
  .switch {
    width: max-content;
  }
  .head {
    align-items: start;
  }
}
@media(prefers-reduced-motion:reduce) {
  * {
    transition: none !important;
  }
}
`;
