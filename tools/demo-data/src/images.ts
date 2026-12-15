/**
 * The demo's pictures, drawn here as SVG so nothing in the demo comes from
 * anywhere else (no photos, no third-party artwork). No text inside the
 * images: labels are annotations, which the demo is there to show.
 */
export interface DemoImage {
	filename: string;
	width: number;
	height: number;
	svg: string;
}

export const floorPlan: DemoImage = {
	filename: "floor-plan.svg",
	width: 1200,
	height: 800,
	svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" width="1200" height="800">
<rect width="1200" height="800" fill="#f7f4ee"/>
<g fill="none" stroke="#3b3f46" stroke-width="10" stroke-linejoin="round">
<rect x="80" y="80" width="1040" height="640" fill="#ffffff"/>
<path d="M80 420H520M640 420H1120M700 80V420M700 420V540M700 660V720"/>
</g>
<g stroke="#ffffff" stroke-width="12"><path d="M520 420H640M700 540V660M300 720H420"/></g>
<g fill="none" stroke="#3b3f46" stroke-width="4"><path d="M520 420A120 120 0 0 1 640 300M700 540A120 120 0 0 0 820 660M300 720A120 120 0 0 1 420 600"/></g>
<g fill="#e3e8ef" stroke="#8a93a0" stroke-width="4">
<rect x="110" y="110" width="420" height="80" rx="6"/><rect x="110" y="190" width="80" height="200" rx="6"/>
<rect x="320" y="250" width="200" height="100" rx="10"/>
<rect x="760" y="120" width="300" height="130" rx="14"/><rect x="820" y="290" width="180" height="80" rx="8"/>
<rect x="130" y="480" width="260" height="170" rx="10"/><rect x="800" y="470" width="260" height="110" rx="12"/>
</g>
<g fill="#c9d3df" stroke="#8a93a0" stroke-width="3"><circle cx="170" cy="150" r="22"/><circle cx="240" cy="150" r="22"/><rect x="380" y="124" width="110" height="52" rx="8"/></g>
<g stroke="#8ab6d6" stroke-width="10"><path d="M200 80H440M820 80H1000M1120 180V330M1120 500V640"/></g>
</svg>`,
};

export const lake: DemoImage = {
	filename: "lake.svg",
	width: 1200,
	height: 720,
	svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 720" width="1200" height="720">
<defs>
<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8fc7ee"/><stop offset="1" stop-color="#fde7c2"/></linearGradient>
<linearGradient id="water" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5fa8cf"/><stop offset="1" stop-color="#2f6f9a"/></linearGradient>
</defs>
<rect width="1200" height="720" fill="url(#sky)"/>
<circle cx="930" cy="170" r="70" fill="#fff3c4"/>
<path d="M0 430L170 250L300 360L470 170L640 380L760 290L930 420L1060 330L1200 440V520H0Z" fill="#7d93a8"/>
<path d="M470 170L540 255L500 245L470 275L440 240L405 250Z" fill="#f4f8fb"/>
<path d="M170 250L215 298L180 292L160 312L135 290Z" fill="#f4f8fb"/>
<path d="M0 470L220 400L420 450L640 395L860 455L1040 410L1200 460V540H0Z" fill="#4f7f63"/>
<rect y="520" width="1200" height="200" fill="url(#water)"/>
<g fill="#2f5d47"><path d="M90 520L120 430L150 520ZM150 520L185 410L220 520ZM1010 520L1045 420L1080 520ZM1080 520L1110 445L1140 520Z"/></g>
<g stroke="#ffffff" stroke-opacity=".45" stroke-width="5" stroke-linecap="round"><path d="M200 580H420M520 620H820M300 660H480M760 570H980"/></g>
<path d="M560 556h110l-18 26h-74z" fill="#8a4b2d"/><path d="M612 556V500l44 44z" fill="#ffffff"/>
</svg>`,
};
