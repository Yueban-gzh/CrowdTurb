"use strict";

const CrowdMap = (() => {
    const palette = [[41,76,172], [52,163,211], [91,226,210], [245,220,121], [255,120,98]];

    function layout(canvas, bounds) {
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        const [x0, y0, x1, y1] = bounds;
        const scale = Math.min((width - 62) / (x1 - x0), (height - 66) / (y1 - y0));
        const plotWidth = (x1 - x0) * scale;
        const plotHeight = (y1 - y0) * scale;
        const left = (width - plotWidth) / 2;
        const top = (height - plotHeight) / 2;
        return {
            x0, y0, x1, y1, left, top, width: plotWidth, height: plotHeight, scale,
            x: (x) => left + (x - x0) * scale,
            y: (y) => top + (y1 - y) * scale,
        };
    }

    function clear(canvas, ctx) {
        const dpr = window.devicePixelRatio || 1;
        const width = Math.round(canvas.clientWidth * dpr);
        const height = Math.round(canvas.clientHeight * dpr);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    }

    function makeDensity(bounds) {
        const [x0, y0, x1, y1] = bounds;
        const raster = document.createElement("canvas");
        raster.width = Math.ceil((x1 - x0) / .25);
        raster.height = Math.ceil((y1 - y0) / .25);
        const rasterCtx = raster.getContext("2d");
        const image = rasterCtx.createImageData(raster.width, raster.height);
        const heat = new Float32Array(raster.width * raster.height);

        return function drawDensity(ctx, people, geometry, maxDensity, visible) {
            const cols = raster.width, rows = raster.height;
            const dx = (x1 - x0) / cols, dy = (y1 - y0) / rows;
            const sigma = .70, sigma2 = sigma * sigma, radius = 3 * sigma;
            const normalization = 1 / (2 * Math.PI * sigma2);
            heat.fill(0);
            for (const [, x, y] of people) {
                const left = Math.max(0, Math.floor((x - radius - x0) / dx));
                const right = Math.min(cols - 1, Math.ceil((x + radius - x0) / dx));
                const top = Math.max(0, Math.floor((y1 - y - radius) / dy));
                const bottom = Math.min(rows - 1, Math.ceil((y1 - y + radius) / dy));
                for (let row = top; row <= bottom; row++) {
                    const dy2 = (y1 - (row + .5) * dy - y) ** 2;
                    for (let col = left; col <= right; col++) {
                        const d2 = (x0 + (col + .5) * dx - x) ** 2 + dy2;
                        heat[row * cols + col] += normalization * Math.exp(-d2 / (2 * sigma2));
                    }
                }
            }
            let peak = 0;
            for (let k = 0; k < heat.length; k++) {
                const value = heat[k];
                peak = Math.max(value, peak);
                if (!visible) continue;
                const ratio = Math.min(1, value / maxDensity);
                const position = ratio * (palette.length - 1);
                const base = Math.min(Math.floor(position), palette.length - 2);
                const offset = position - base;
                for (let c = 0; c < 3; c++) image.data[4 * k + c] = palette[base][c] * (1 - offset) + palette[base + 1][c] * offset;
                image.data[4 * k + 3] = Math.min(218, ratio * 510);
            }
            if (visible) {
                rasterCtx.putImageData(image, 0, 0);
                ctx.drawImage(raster, geometry.left, geometry.top, geometry.width, geometry.height);
            }
            return peak;
        };
    }

    function grid(ctx, g) {
        const {x, y, x0, y0, x1, y1, left, top, width, height} = g;
        ctx.strokeStyle = "#28404e";
        ctx.fillStyle = "#a2b7c4";
        ctx.lineWidth = 1;
        ctx.font = "11px Geist, sans-serif";
        const spacing = width < 440 ? 4 : 2;
        ctx.beginPath();
        ctx.textAlign = "center";
        for (let m = Math.ceil(x0 / spacing) * spacing; m <= x1; m += spacing) {
            ctx.moveTo(x(m), top);
            ctx.lineTo(x(m), top + height);
            ctx.fillText(m, x(m), top + height + 17);
        }
        ctx.textAlign = "right";
        for (let m = Math.ceil(y0 / spacing) * spacing; m <= y1; m += spacing) {
            ctx.moveTo(left, y(m));
            ctx.lineTo(left + width, y(m));
            ctx.fillText(m, left - 8, y(m) + 4);
        }
        ctx.stroke();
        ctx.textAlign = "left";
        ctx.fillText("Y (m)", left, top - 10);
        ctx.textAlign = "right";
        ctx.fillText("X (m)", left + width, top + height + 28);
        ctx.strokeStyle = "#536d7d";
        ctx.strokeRect(left, top, width, height);
    }

    function person(ctx, g, point, showDirection = true) {
        const [, x, y, vx, vy] = point;
        const px = g.x(x), py = g.y(y), speed = Math.hypot(vx, vy);
        ctx.fillStyle = "#e1fff7";
        ctx.beginPath();
        ctx.arc(px, py, 2.7, 0, Math.PI * 2);
        ctx.fill();
        if (!showDirection || speed < .06) return;
        const magnitude = Math.min(1.15, .60 * speed) * g.scale;
        const angle = Math.atan2(-vy, vx);
        const endX = px + Math.cos(angle) * magnitude;
        const endY = py + Math.sin(angle) * magnitude;
        const tip = Math.min(5, magnitude * .38);
        ctx.strokeStyle = "#b3ffec";
        ctx.lineWidth = 1.5;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(endX, endY);
        for (const side of [-.55, .55]) {
            ctx.moveTo(endX, endY);
            ctx.lineTo(endX - tip * Math.cos(angle + side), endY - tip * Math.sin(angle + side));
        }
        ctx.stroke();
    }

    return {layout, clear, makeDensity, grid, person};
})();
