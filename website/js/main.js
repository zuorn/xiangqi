/* ============================================================
   RCHESS — 静态站脚本
   1) 用 SVG 绘制棋盘与开局棋子
   2) 绘制局势曲线
   3) 顶部导航、滚动显现、复制按钮
   ============================================================ */

(() => {
  "use strict";

  const NS = "http://www.w3.org/2000/svg";
  const CELL = 47;
  const MX = 44;
  const MY = 44;
  const BOARD_W = MX * 2 + CELL * 8; // 444
  const BOARD_H = MY * 2 + CELL * 9; // 491

  let uid = 0;

  const svgEl = (tag, attrs = {}) => {
    const node = document.createElementNS(NS, tag);
    for (const key in attrs) node.setAttribute(key, attrs[key]);
    return node;
  };

  const fx = (file) => MX + file * CELL;
  const fy = (rank) => MY + rank * CELL;

  /* ---------------- 棋盘 ---------------- */

  const BACK_RED = ["車", "馬", "相", "仕", "帥", "仕", "相", "馬", "車"];
  const BACK_BLACK = ["車", "馬", "象", "士", "將", "士", "象", "馬", "車"];

  const PIECES = [];
  BACK_BLACK.forEach((ch, file) => PIECES.push({ file, rank: 0, ch, side: "black" }));
  [1, 7].forEach((file) => PIECES.push({ file, rank: 2, ch: "炮", side: "black" }));
  [0, 2, 4, 6, 8].forEach((file) => PIECES.push({ file, rank: 3, ch: "卒", side: "black" }));
  [0, 2, 4, 6, 8].forEach((file) => PIECES.push({ file, rank: 6, ch: "兵", side: "red" }));
  [1, 7].forEach((file) => PIECES.push({ file, rank: 7, ch: "炮", side: "red" }));
  BACK_RED.forEach((ch, file) => PIECES.push({ file, rank: 9, ch, side: "red" }));

  function drawMark(parent, x, y, sides, color) {
    const gap = 6;
    const len = 7;
    const dxs = sides === "both" ? [-1, 1] : [sides];
    for (const dx of dxs) {
      for (const dy of [-1, 1]) {
        parent.appendChild(
          svgEl("path", {
            d: `M${x + dx * gap} ${y + dy * gap - dy * len}L${x + dx * gap} ${y + dy * gap}L${x + dx * gap - dx * len} ${y + dy * gap}`,
            fill: "none",
            stroke: color,
            "stroke-width": "1.1"
          })
        );
      }
    }
  }

  function buildBoard(target, options = {}) {
    if (!target) return;
    const marks = options.marks !== false;
    const n = ++uid;

    target.setAttribute("viewBox", `0 0 ${BOARD_W} ${BOARD_H}`);

    const defs = svgEl("defs");

    const wood = svgEl("linearGradient", { id: `wood${n}`, x1: "0", y1: "0", x2: "1", y2: "1" });
    wood.appendChild(svgEl("stop", { offset: "0", "stop-color": "#f3dbb2" }));
    wood.appendChild(svgEl("stop", { offset: "0.48", "stop-color": "#e6c594" }));
    wood.appendChild(svgEl("stop", { offset: "1", "stop-color": "#d4a86f" }));
    defs.appendChild(wood);

    const red = svgEl("radialGradient", { id: `red${n}`, cx: "0.42", cy: "0.34", r: "0.78" });
    red.appendChild(svgEl("stop", { offset: "0", "stop-color": "#fdf4df" }));
    red.appendChild(svgEl("stop", { offset: "0.7", "stop-color": "#f2ddb8" }));
    red.appendChild(svgEl("stop", { offset: "1", "stop-color": "#e3c295" }));
    defs.appendChild(red);

    const black = svgEl("radialGradient", { id: `blk${n}`, cx: "0.42", cy: "0.34", r: "0.78" });
    black.appendChild(svgEl("stop", { offset: "0", "stop-color": "#464d51" }));
    black.appendChild(svgEl("stop", { offset: "0.65", "stop-color": "#2b3034" }));
    black.appendChild(svgEl("stop", { offset: "1", "stop-color": "#1a1e21" }));
    defs.appendChild(black);

    target.appendChild(defs);

    // 木纹底板
    target.appendChild(
      svgEl("rect", {
        x: 0,
        y: 0,
        width: BOARD_W,
        height: BOARD_H,
        fill: `url(#wood${n})`
      })
    );

    // 木纹细线
    const grain = svgEl("g", { opacity: "0.14" });
    for (let i = 0; i < 14; i += 1) {
      const yy = 18 + i * 34 + ((i % 3) * 5);
      grain.appendChild(
        svgEl("path", {
          d: `M6 ${yy} C ${BOARD_W * 0.3} ${yy - 4}, ${BOARD_W * 0.65} ${yy + 4}, ${BOARD_W - 6} ${yy + 1}`,
          fill: "none",
          stroke: "#8a6038",
          "stroke-width": "0.9"
        })
      );
    }
    target.appendChild(grain);

    // 外框
    target.appendChild(
      svgEl("rect", {
        x: 10,
        y: 10,
        width: BOARD_W - 20,
        height: BOARD_H - 20,
        fill: "none",
        stroke: "rgba(96,64,38,0.55)",
        "stroke-width": "1.4"
      })
    );
    target.appendChild(
      svgEl("rect", {
        x: 15,
        y: 15,
        width: BOARD_W - 30,
        height: BOARD_H - 30,
        fill: "none",
        stroke: "rgba(96,64,38,0.22)",
        "stroke-width": "1"
      })
    );

    // 棋盘线
    const lineColor = "rgba(88,57,33,0.62)";
    const grid = svgEl("g", { stroke: lineColor, "stroke-width": "1.15", "stroke-linecap": "butt" });

    for (let r = 0; r < 10; r += 1) {
      grid.appendChild(
        svgEl("line", { x1: fx(0), y1: fy(r), x2: fx(8), y2: fy(r) })
      );
    }
    for (let f = 0; f < 9; f += 1) {
      if (f === 0 || f === 8) {
        grid.appendChild(svgEl("line", { x1: fx(f), y1: fy(0), x2: fx(f), y2: fy(9) }));
      } else {
        grid.appendChild(svgEl("line", { x1: fx(f), y1: fy(0), x2: fx(f), y2: fy(4) }));
        grid.appendChild(svgEl("line", { x1: fx(f), y1: fy(5), x2: fx(f), y2: fy(9) }));
      }
    }

    // 九宫斜线
    grid.appendChild(svgEl("line", { x1: fx(3), y1: fy(0), x2: fx(5), y2: fy(2) }));
    grid.appendChild(svgEl("line", { x1: fx(5), y1: fy(0), x2: fx(3), y2: fy(2) }));
    grid.appendChild(svgEl("line", { x1: fx(3), y1: fy(7), x2: fx(5), y2: fy(9) }));
    grid.appendChild(svgEl("line", { x1: fx(5), y1: fy(7), x2: fx(3), y2: fy(9) }));

    target.appendChild(grid);

    // 炮位与兵位的定位角标
    if (marks) {
      const mc = "rgba(88,57,33,0.5)";
      [[1, 2], [7, 2], [1, 7], [7, 7]].forEach(([f, r]) => {
        drawMark(target, fx(f), fy(r), "both", mc);
      });
      [3, 6].forEach((r) => {
        [0, 2, 4, 6, 8].forEach((f) => {
          const sides = f === 0 ? "right" : f === 8 ? "left" : "both";
          drawMark(target, fx(f), fy(r), sides, mc);
        });
      });
    }

    // 楚河汉界
    const river = svgEl("g", {
      fill: "#6d4a2a",
      opacity: "0.62",
      "font-size": "20",
      "letter-spacing": "9"
    });
    river.appendChild(svgEl("text", { x: BOARD_W / 2 - 84, y: fy(4.5) + 1 })).textContent = "楚 河";
    river.appendChild(svgEl("text", { x: BOARD_W / 2 + 84, y: fy(4.5) + 1 })).textContent = "汉 界";
    target.appendChild(river);

    // 棋子
    const pieces = svgEl("g", { class: "pieces" });
    PIECES.forEach(({ file, rank, ch, side }) => {
      const cx = fx(file);
      const cy = fy(rank);
      const g = svgEl("g", {
        class: `piece piece-${side}`,
        transform: `translate(${cx} ${cy})`
      });

      g.appendChild(
        svgEl("circle", {
          r: "19.5",
          fill: side === "red" ? `url(#red${n})` : `url(#blk${n})`,
          stroke: side === "red" ? "#962e24" : "#0f1214",
          "stroke-width": "2.2"
        })
      );
      g.appendChild(
        svgEl("circle", {
          r: "15.6",
          fill: "none",
          stroke: side === "red" ? "rgba(150,46,36,0.55)" : "rgba(240,226,200,0.28)",
          "stroke-width": "1"
        })
      );

      const t = svgEl("text", {
        y: "1",
        "font-size": "25",
        "font-weight": "500",
        fill: side === "red" ? "#8c2a21" : "#f0e2c8"
      });
      t.textContent = ch;
      g.appendChild(t);

      pieces.appendChild(g);
    });
    target.appendChild(pieces);
  }

  /* ---------------- 局势曲线 ---------------- */

  function buildSpark(target) {
    if (!target) return;
    const w = 220;
    const h = 84;
    const pad = { l: 8, r: 26, t: 10, b: 12 };
    const data = [4, 9, 6, 15, 22, 17, 27, 24, 34, 29, 41, 37, 47, 52, 48, 58];
    const min = -12;
    const max = 72;

    const px = (i) =>
      pad.l + (i / (data.length - 1)) * (w - pad.l - pad.r);
    const py = (v) =>
      pad.t + (1 - (v - min) / (max - min)) * (h - pad.t - pad.b);

    // 网格
    [0, 3, 6].forEach((i) => {
      target.appendChild(
        svgEl("line", {
          x1: pad.l,
          y1: pad.t + i * ((h - pad.t - pad.b) / 6),
          x2: w - pad.r,
          y2: pad.t + i * ((h - pad.t - pad.b) / 6),
          stroke: "rgba(255,255,255,0.08)"
        })
      );
    });

    // 零线
    target.appendChild(
      svgEl("line", {
        x1: pad.l,
        y1: py(0),
        x2: w - pad.r,
        y2: py(0),
        stroke: "rgba(255,255,255,0.16)",
        "stroke-dasharray": "3 3"
      })
    );

    const pts = data.map((v, i) => [px(i), py(v)]);

    // 面积
    const areaGrad = svgEl("linearGradient", { id: `area${++uid}`, x1: "0", y1: "0", x2: "0", y2: "1" });
    areaGrad.appendChild(svgEl("stop", { offset: "0", "stop-color": "rgba(179,131,58,0.34)" }));
    areaGrad.appendChild(svgEl("stop", { offset: "1", "stop-color": "rgba(179,131,58,0)" }));
    const defs = svgEl("defs");
    defs.appendChild(areaGrad);
    target.appendChild(defs);

    const area = svgEl("path", {
      d:
        `M${pts[0][0]} ${py(0)}` +
        pts.map(([x, y]) => `L${x} ${y}`).join("") +
        `L${pts[pts.length - 1][0]} ${py(0)}Z`,
      fill: `url(#${areaGrad.id})`
    });
    target.appendChild(area);

    // 平滑折线
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 1; i < pts.length; i += 1) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      const mx = (x0 + x1) / 2;
      d += `C${mx} ${y0}, ${mx} ${y1}, ${x1} ${y1}`;
    }
    target.appendChild(
      svgEl("path", { d, fill: "none", stroke: "#d9b273", "stroke-width": "1.6" })
    );

    // 末点
    const last = pts[pts.length - 1];
    target.appendChild(svgEl("circle", { cx: last[0], cy: last[1], r: "2.6", fill: "#f0cd8c" }));

    // 刻度
    const labels = [
      [max, "+60"],
      [0, "0"],
      [min, "−60"]
    ];
    labels.forEach(([v, label]) => {
      const t = svgEl("text", {
        x: w - 4,
        y: py(v) + 1,
        "text-anchor": "end",
        "font-size": "7",
        fill: "rgba(255,255,255,0.38)",
        "font-family": "monospace"
      });
      t.textContent = label;
      target.appendChild(t);
    });
  }

  /* ---------------- 页面交互 ---------------- */

  const header = document.getElementById("header");
  const onScroll = () => {
    header.classList.toggle("scrolled", window.scrollY > 10);
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // 当前区块高亮
  const navLinks = Array.from(document.querySelectorAll(".nav a"));
  const sections = navLinks
    .map((a) => document.querySelector(a.getAttribute("href")))
    .filter(Boolean);

  if (sections.length) {
    const spy = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          navLinks.forEach((a) => {
            a.classList.toggle(
              "active",
              a.getAttribute("href") === `#${entry.target.id}`
            );
          });
        });
      },
      { rootMargin: "-45% 0px -50% 0px" }
    );
    sections.forEach((s) => spy.observe(s));
  }

  // 滚动显现
  const reveals = Array.from(document.querySelectorAll(".reveal"));
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("in");
          io.unobserve(entry.target);
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -8% 0px" }
    );
    reveals.forEach((node, i) => {
      node.style.transitionDelay = `${Math.min(i, 6) * 60}ms`;
      io.observe(node);
    });
  } else {
    reveals.forEach((node) => node.classList.add("in"));
  }

  // 复制命令
  document.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy") || "";
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = "已复制";
      } catch (err) {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand("copy");
          btn.textContent = "已复制";
        } catch (e) {
          btn.textContent = "复制失败";
        }
        ta.remove();
      }
      setTimeout(() => {
        btn.textContent = "复制";
      }, 1600);
    });
  });

  // 年份
  const year = document.getElementById("year");
  if (year) year.textContent = String(new Date().getFullYear());

  // 绘制
  buildBoard(document.getElementById("hero-board"), { marks: true });
  buildBoard(document.getElementById("stage-board"), { marks: true });
  buildSpark(document.getElementById("hero-spark"));
})();

