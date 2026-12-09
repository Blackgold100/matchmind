// Draws a slip as a picture (for WhatsApp status, groups, etc.) and shares or downloads it.
(function () {
  function wrap(ctx, text, max) {
    const words = String(text).split(' ');
    const lines = [];
    let cur = '';
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      if (ctx.measureText(t).width > max && cur) { lines.push(cur); cur = w; } else cur = t;
    }
    if (cur) lines.push(cur);
    return lines;
  }

  function draw(slip) {
    const W = 1080, PAD = 64, ROW = 172;
    const H = 330 + slip.legs.length * ROW + 330;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const x = c.getContext('2d');
    const font = (w, s) => `${w} ${s}px -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;

    const bg = x.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0b1220'); bg.addColorStop(1, '#13233f');
    x.fillStyle = bg; x.fillRect(0, 0, W, H);
    x.fillStyle = '#2fd17c'; x.fillRect(0, 0, W, 14);

    x.fillStyle = '#2fd17c'; x.font = font(800, 34); x.fillText('◉ MatchMind', PAD, 92);
    x.fillStyle = '#e7ecf5'; x.font = font(800, 68); x.fillText(slip.name, PAD, 188);
    x.fillStyle = '#8a97b1'; x.font = font(600, 30);
    x.fillText(`${slip.legs.length} games`, PAD, 240);

    let y = 290;
    slip.legs.forEach((l, i) => {
      x.fillStyle = 'rgba(255,255,255,0.05)';
      x.beginPath(); x.roundRect(PAD - 16, y, W - 2 * PAD + 32, ROW - 18, 22); x.fill();
      x.fillStyle = '#2fd17c'; x.font = font(800, 36); x.fillText(String(i + 1), PAD + 8, y + 56);
      x.fillStyle = '#e7ecf5'; x.font = font(700, 34);
      x.fillText(wrap(x, l.m, 620)[0], PAD + 64, y + 54);
      x.fillStyle = '#8a97b1'; x.font = font(500, 24);
      x.fillText(`${l.lg}${l.t ? ' · ' + l.t : ''}`, PAD + 64, y + 90);
      x.fillStyle = '#2fd17c'; x.font = font(700, 30);
      x.fillText('✔ ' + wrap(x, l.p, 640)[0], PAD + 64, y + 132);
      x.textAlign = 'right';
      x.fillStyle = '#2fd17c'; x.font = font(800, 40); x.fillText(Math.round(l.pr * 100) + '%', W - PAD, y + 62);
      x.fillStyle = '#e7ecf5'; x.font = font(700, 30); x.fillText('@' + l.o, W - PAD, y + 112);
      x.textAlign = 'left';
      y += ROW;
    });

    y += 20;
    x.fillStyle = 'rgba(255,255,255,0.12)'; x.fillRect(PAD, y, W - 2 * PAD, 2);
    x.fillStyle = '#8a97b1'; x.font = font(600, 26);
    x.fillText('TOTAL ODDS', PAD, y + 56); x.fillText('CHANCE ALL LAND', W / 2 + 20, y + 56);
    x.fillStyle = '#e7ecf5'; x.font = font(800, 64);
    x.fillText(slip.odds.toFixed(2) + (slip.real ? '' : '*'), PAD, y + 128);
    x.fillText(Math.round(slip.prob * 100) + '%', W / 2 + 20, y + 128);

    const fy = H - 130;
    const g = x.createLinearGradient(0, fy - 40, W, fy + 80);
    g.addColorStop(0, '#f4b740'); g.addColorStop(1, '#ff8a4c');
    x.fillStyle = g; x.beginPath(); x.roundRect(PAD - 16, fy - 46, W - 2 * PAD + 32, 110, 24); x.fill();
    x.fillStyle = '#1a1205'; x.font = 'italic ' + font(900, 40); x.textAlign = 'center';
    x.fillText('🍀 ' + slip.luck + ' 🍀', W / 2, fy + 22);
    x.fillStyle = '#8a97b1'; x.font = font(500, 22);
    x.fillText(slip.real ? 'Probabilities, not promises.' : '* estimated odds: check your bookmaker · Probabilities, not promises.', W / 2, H - 30);
    x.textAlign = 'left';
    return c;
  }

  document.addEventListener('click', function (e) {
    const btn = e.target.closest('.slip-img');
    if (!btn) return;
    let slip;
    try { slip = JSON.parse(btn.getAttribute('data-slip')); } catch (err) { return; }
    const canvas = draw(slip);
    const name = slip.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.png';
    canvas.toBlob(function (blob) {
      const file = new File([blob], name, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: slip.name }).catch(function () {});
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
      }
    }, 'image/png');
  });
})();
