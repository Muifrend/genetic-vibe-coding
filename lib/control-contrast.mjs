// Evaluated in Chromium after the walkthrough has enumerated actionable controls.
// Measure only plainly painted text. Native inputs, graphic labels, blending and
// uncertain or transparent backgrounds are left to the screenshot reviewer.
export function readControlContrast() {
  const findings = [];
  function solidRgb(value) {
    const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(value);
    return rgb && rgb.slice(1).map(Number);
  }
  function luminance(rgb) {
    const linear = rgb.map(channel => {
      const x = channel / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126*linear[0] + 0.7152*linear[1] + 0.0722*linear[2];
  }
  for (const element of window.__gvcControls || []) {
    if (findings.length === 4) break;
    if (element.childElementCount || !element.matches('button,a[href],summary,[role="button"],[role="tab"]') ||
        element.closest(':disabled,[aria-disabled="true"],[inert]')) continue;
    const label = element.innerText.trim().slice(0,80);
    const box = element.getBoundingClientRect();
    if (!label || !box.width || !box.height || box.x < 0 || box.y < 0 || box.right > innerWidth || box.bottom > innerHeight ||
        document.elementFromPoint(box.x + box.width/2, box.y + box.height/2) !== element) continue;
    const style = getComputedStyle(element);
    const fg = solidRgb(style.webkitTextFillColor || style.color), bg = solidRgb(style.backgroundColor);
    if (!fg || !bg || style.backgroundImage !== 'none' || style.textShadow !== 'none' || style.boxShadow.includes('inset') ||
        ['::before','::after'].some(p => !['none','normal'].includes(getComputedStyle(element,p).content))) continue;
    let uncertain = false;
    for (let parent = element; parent; parent = parent.parentElement) {
      const paint = getComputedStyle(parent);
      if (paint.opacity !== '1' || paint.mixBlendMode !== 'normal' || paint.filter !== 'none' ||
          (paint.backdropFilter && paint.backdropFilter !== 'none') || (paint.maskImage && paint.maskImage !== 'none')) {
        uncertain = true;
        break;
      }
    }
    if (uncertain) continue;
    const a = luminance(fg), b = luminance(bg);
    const ratio = (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
    if (ratio < 2 && !findings.some(issue=>issue.label===label)) {
      findings.push({label,ratio:Math.round(ratio*100)/100,foreground:style.color,background:style.backgroundColor});
    }
  }
  return findings;
}
