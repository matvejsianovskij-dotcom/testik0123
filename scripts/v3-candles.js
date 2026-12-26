// Распознавание свечей на скриншоте по цвету. Работает целиком в браузере.
// Это простой разбор тренда, не нейросеть.
window.V3Candles = (function () {
    const WINDOW = 20;     // сколько последних свечей оцениваем
    const MIN = 10;        // меньше — сигнала нет

    function colorOf(r, g, b) {
        const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
        if (max < 90 || d / max < 0.45) return 0;
        const h = 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
        if (h >= 80 && h <= 180) return 1;       // зелёная
        if (h <= 18 || h >= 335) return 2;       // красная
        return 0;
    }

    // Связные пятна одного цвета
    function blobs(data, W, H) {
        const mask = new Uint8Array(W * H);
        for (let i = 0; i < W * H; i++) mask[i] = colorOf(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
        eraseLines(mask, W, H);
        const out = [], stack = [];
        for (let s = 0; s < W * H; s++) {
            const c = mask[s];
            if (!c) continue;
            let x0 = W, x1 = 0, y0 = H, y1 = 0, area = 0;
            mask[s] = 0; stack.push(s);
            while (stack.length) {
                const p = stack.pop(), x = p % W, y = (p - x) / W;
                area++;
                if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
                for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W]) {
                    if (q >= 0 && q < W * H && mask[q] === c) { mask[q] = 0; stack.push(q); }
                }
            }
            out.push({ c, x0, x1, y0, y1, w: x1 - x0 + 1, h: y1 - y0 + 1, area });
        }
        return out;
    }

    // Линию цены и широкие плашки стираем, но свечу, которую линия пересекает, не разрываем
    function eraseLines(mask, W, H) {
        const long = new Uint8Array(W * H);
        for (let y = 0; y < H; y++) {
            for (let x = 0, from = 0; x <= W; x++) {
                if (x < W && x > from && mask[y * W + x] === mask[y * W + from]) continue;
                if (x < W && x === from) continue;
                if (mask[y * W + from] && x - from > W * 0.1) long.fill(1, y * W + from, y * W + x);
                from = x;
            }
        }
        for (let x = 0; x < W; x++) {
            for (let y = 0; y < H; y++) {
                if (!long[y * W + x]) continue;
                let end = y;
                while (end + 1 < H && long[(end + 1) * W + x]) end++;
                const c = mask[y * W + x];
                const crosses = y > 0 && end < H - 1 && mask[(y - 1) * W + x] === c && mask[(end + 1) * W + x] === c;
                if (!crosses) for (let i = y; i <= end; i++) mask[i * W + x] = 0;
                y = end;
            }
        }
    }

    function candles(data, W, H) {
        // кнопки, линии и мелкий мусор отсекаем по размеру
        const list = blobs(data, W, H).filter(b => b.w >= 3 && b.w <= W * 0.05 && b.h >= 2 && b.area >= 8);
        if (!list.length) return [];
        const widths = list.map(b => b.w).sort((a, b) => a - b);
        const mid = widths[widths.length >> 1];
        const same = list.filter(b => b.w >= mid * 0.6 && b.w <= mid * 1.6);
        // на одной вертикали берём верхнее пятно: внизу обычно объёмы и индикаторы
        same.sort((a, b) => a.y0 - b.y0);
        const picked = [];
        for (const b of same) {
            if (!picked.some(p => b.x0 <= p.x1 && b.x1 >= p.x0)) picked.push(b);
        }
        picked.sort((a, b) => a.x0 - b.x0);
        return longestRun(picked, H);
    }

    // Свечи идут подряд: подписи и значки в стороне от ряда отбрасываем
    function longestRun(list, H) {
        if (list.length < 2) return list;
        const median = a => a.sort((x, y) => x - y)[a.length >> 1];
        const pitch = median(list.slice(1).map((b, i) => b.x0 - list[i].x0));
        const height = median(list.map(b => b.h));
        let best = [], cur = [list[0]];
        for (let i = 1; i < list.length; i++) {
            const a = list[i - 1], b = list[i];
            const jump = Math.max(b.y0 - a.y1, a.y0 - b.y1);
            if (b.x0 - a.x0 > pitch * 2.5 || jump > Math.max(height * 2, H * 0.05)) {
                if (cur.length > best.length) best = cur;
                cur = [];
            }
            cur.push(b);
        }
        return cur.length > best.length ? cur : best;
    }

    function trend(all) {
        const last = all.slice(-WINDOW);
        const n = last.length;
        const res = {
            total: all.length, used: n,
            green: last.filter(b => b.c === 1).length,
            signal: "none", strength: "medium", recognized: all.length >= MIN
        };
        res.red = n - res.green;
        if (!res.recognized) return res;

        // волатильность: последние 5 свечей против среднего размера
        const avg = a => a.reduce((sum, b) => sum + b.h, 0) / a.length;
        const ratio = avg(last.slice(-5)) / avg(last);
        res.volat = ratio > 1.25 ? 2 : ratio < 0.8 ? 0 : 1;

        // цена закрытия: верх зелёной свечи, низ красной (ось Y на экране направлена вниз)
        const ys = last.map(b => -(b.c === 1 ? b.y0 : b.y1));
        const mx = (n - 1) / 2, my = ys.reduce((a, b) => a + b, 0) / n;
        let sxy = 0, sxx = 0, syy = 0;
        ys.forEach((y, x) => { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; syy += (y - my) ** 2; });
        // направление даём всегда: без наклона берём цвет последней свечи
        const lastUp = last[n - 1].c === 1;
        res.signal = lastUp ? "up" : "down";
        res.strength = "weak";
        if (!syy) return res;
        const slope = sxy / sxx;
        const fit = (sxy * sxy) / (sxx * syy);                       // насколько ровный тренд
        res.fit = Math.round(fit * 100);
        const range = Math.max(...ys) - Math.min(...ys);
        const move = (slope * (n - 1)) / range;                       // доля диапазона
        const tail = (ys[n - 1] - ys[n - 4]) / range;                // последние свечи
        const dir = Math.sign(slope);
        if (dir) res.signal = dir > 0 ? "up" : "down";
        if (Math.abs(move) < 0.35 || fit < 0.35 || tail * dir < -0.25) return res;
        res.strength = fit > 0.65 ? "high" : "medium";
        return res;
    }

    return {
        read(img) {
            const c = document.createElement("canvas");
            const k = Math.min(1, 1200 / img.naturalWidth);
            c.width = Math.round(img.naturalWidth * k);
            c.height = Math.round(img.naturalHeight * k);
            const g = c.getContext("2d", { willReadFrequently: true });
            g.drawImage(img, 0, 0, c.width, c.height);
            return trend(candles(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height));
        }
    };
})();
