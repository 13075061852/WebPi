// These are loading illustrations, independent of the user's media and prompt.
// SVG references are document-wide, including when multiple tools run at once.
let nextScene = 0;

export function mediaScene(video) {
  const id = 'media-art-' + ++nextScene;
  return video ? film(id) : photograph(id);
}

function photograph(id) {
  return `<div class="media-print">
    <svg viewBox="0 0 160 112" aria-hidden="true">
      <defs>
        <linearGradient id="${id}-sky" x2="0" y2="1">
          <stop stop-color="#7096bd"/><stop offset=".52" stop-color="#f6dec2"/><stop offset="1" stop-color="#fff3d2"/>
        </linearGradient>
        <linearGradient id="${id}-water" x2="0" y2="1">
          <stop stop-color="#b5cbd0"/><stop offset="1" stop-color="#547994"/>
        </linearGradient>
        <path id="${id}-ridge" d="M0 43 15 38 24 41 41 25 56 39 63 37 77 49 88 44 101 54 116 47 132 52 149 40 160 45V72H0Z"/>
        <path id="${id}-snow" d="m20 45 21-20 18 18-13-7 2 7-10-10-5 8 1-4Z M51 46 63 37 77 49 63 42 66 47 60 43Z"/>
        <path id="${id}-hill" d="M0 46 16 44 31 51 46 48 59 55 79 61 95 64 110 61 133 56 160 46V72H0Z"/>
        <path id="${id}-shore" d="M0 51Q21 54 34 62T82 73H0Z M160 55Q140 61 135 65T110 73H160Z"/>
        <path id="${id}-rock" d="M0 81 14 78 25 82 38 81 47 87 72 89 76 93 67 96 79 103 92 106 98 112H0Z"/>
        <path id="${id}-cat" d="M45 89Q40 88 41 82C41 75 48 72 47 67Q43 64 45 58L44 51 51 56Q54 55 57 56L63 51 62 60Q63 66 57 68C56 73 61 80 59 86L62 89Z"/>
        <path id="${id}-tail" d="M46 86Q35 91 31 82C28 75 33 72 30 68Q27 64 24 67"/>
        <path id="${id}-birds" d="M70 26q4-1 7 3 1-4 6-5m-1-6q3 0 5 2 1-3 5-3m-3 13q2-1 4 1l4-3"/>
        <pattern id="${id}-dots" width="6" height="6" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r=".65" fill="#708292" opacity=".5"/>
        </pattern>
        <clipPath id="${id}-reveal">
          <path class="media-develop" d="M-190 0H11L-11 112H-190Z"/>
        </clipPath>
      </defs>
      <rect width="160" height="112" fill="#f3f3ef"/>
      <rect width="160" height="112" fill="url(#${id}-dots)"/>
      <g fill="none" stroke="#8796a1" stroke-width="1.2" stroke-linejoin="round">
        <circle cx="117" cy="32" r="17"/>
        <use href="#${id}-ridge"/><use href="#${id}-snow"/>
        <use href="#${id}-hill" fill="#e1e7e8"/><use href="#${id}-shore" fill="#bac8ce"/>
        <path d="M86 80h44m-28 6h34m-50 6h37m-12 6h37"/>
        <use href="#${id}-rock" fill="#a3b0b8"/><use href="#${id}-birds"/>
      </g>
      <g clip-path="url(#${id}-reveal)">
        <rect width="160" height="112" fill="url(#${id}-sky)"/>
        <circle cx="117" cy="32" r="17" fill="#ffca75"/>
        <circle cx="117" cy="32" r="15.5" fill="#ffe2a5"/>
        <path fill="#fff" opacity=".6" d="M0 16h14l12 2H0Zm79 21h35l-10 2H70Zm47-13 34-2v3h-41Z"/>
        <use href="#${id}-ridge" fill="#7e96ad"/><use href="#${id}-snow" fill="#fff3df"/>
        <path fill="#637f9e" d="m41 25 16 16 6-4 18 17-22-3-11-8 6 1Z"/>
        <use href="#${id}-hill" fill="#51708b"/>
        <rect y="70" width="160" height="42" fill="url(#${id}-water)"/>
        <use href="#${id}-shore" fill="#304963"/>
        <path stroke="#ffe7b7" stroke-width="1.7" d="M101 76h24m-17 4h22m-31 4h19m-4 5h12m-21 5h12m5 5h8m-18 4h8"/>
        <path stroke="#ecf6fa" opacity=".76" d="M72 79h20m47 2h16M80 92h16m37-3h12m-10 15h28"/>
        <use href="#${id}-rock" fill="#203249"/>
        <path fill="#111f33" d="M0 88 17 86 35 99 67 96 79 103 96 112H0Z"/>
        <use href="#${id}-birds" stroke="#364456" stroke-width="1.6" fill="none"/>
      </g>
      <path class="media-develop" d="M11 0-11 112" fill="none" stroke="#fff" stroke-width="2" opacity=".92"/>
      <use href="#${id}-tail" class="media-tail" fill="none" stroke="#142033" stroke-width="4" stroke-linecap="round"/>
      <use href="#${id}-cat" fill="#142033"/>
      <path d="M56 68q4-1 6-5" stroke="#ffdc9e" fill="none" stroke-width="1.5"/>
    </svg>
  </div>`;
}

function film(id) {
  return `<div class="media-film">
    <svg viewBox="0 0 192 96" aria-hidden="true">
      <defs>
        <linearGradient id="${id}-sky" x2="0" y2="1">
          <stop stop-color="#86afbe"/><stop offset=".6" stop-color="#ffe5bd"/>
        </linearGradient>
        <linearGradient id="${id}-lake" x2="0" y2="1">
          <stop stop-color="#a9d0cc"/><stop offset="1" stop-color="#317787"/>
        </linearGradient>
        <g id="${id}-far">
          <path fill="#829ead" d="M0 44 23 27 31 34 45 30 63 43 75 39 89 44 109 35 128 18 143 30 154 26 170 40 181 34 192 44V61H0Z"/>
          <path fill="#f8ebd7" d="m9 37 14-10 8 7-8-3-3 4 1-4Zm97 1 22-20 15 12-10-4 3 6-10-9-7 9 2-5Zm35-4 13-8 11 10-10-6-2 3-1-3Z"/>
          <path fill="#648597" d="m128 18 15 12-10-4 3 6 12 10-25-6 5-4-3-6Z"/>
        </g>
        <path id="${id}-near" fill="#456d7a" d="M0 49 20 42 47 53 61 54 93 41 116 47 147 54 177 43 192 49V61H0Z"/>
        <path id="${id}-trees" fill="#224956" d="M0 63 8 62 13 58 20 59 23 51 24 58 27 55 31 42 33 52 36 48 38 56 44 53 53 60 67 63Z"/>
        <path id="${id}-ripples" d="M5 69h24m33 5h12m53-8h19m-3 14h31M3 89h16m29-6h19m41 7h25m36-18h14"/>
        <path id="${id}-sail" d="M0 0 20-31V0ZM23-23 37 0H23Z"/>
      </defs>
      <rect width="192" height="96" fill="url(#${id}-sky)"/>
      <circle cx="55" cy="26" r="13" fill="#fff0c1"/>
      <path fill="#fff" opacity=".6" d="M5 22h36l15 2H0Zm98-7h44l-13 2H86Z"/>
      <g class="media-far"><use href="#${id}-far"/><use href="#${id}-far" x="192"/></g>
      <g class="media-near"><use href="#${id}-near"/><use href="#${id}-near" x="192"/></g>
      <rect y="59" width="192" height="37" fill="url(#${id}-lake)"/>
      <g class="media-shore"><use href="#${id}-trees"/><use href="#${id}-trees" x="192"/></g>
      <path d="M42 61h30m-37 4h21m-6 5h22m-32 4h13m3 6h6" stroke="#fff1bb" stroke-width="2"/>
      <g class="media-water" fill="none" stroke="#d3f6f5" opacity=".65" stroke-width="1.3">
        <use href="#${id}-ripples"/><use href="#${id}-ripples" x="192"/>
      </g>
      <g class="media-boat">
        <path d="M78 76h48l-6 5H85Z" fill="#123543"/>
        <path d="M104 40v36" stroke="#223d45" stroke-width="1.4"/>
        <use href="#${id}-sail" x="82" y="74" fill="#fff6e0"/>
        <path d="M105 51 119 74H105Z" fill="#dd7951"/>
        <path d="M81 81H57m33 2h34" stroke="#edf6ea" fill="none" stroke-width="1.5"/>
        <use href="#${id}-sail" fill="#d8eadd" opacity=".34" transform="translate(82 84) scale(1 -.48)"/>
      </g>
    </svg>
  </div>`;
}
