/* Browser-only NSE transaction cost & tax-drag calculator (CNC, MIS, NFO Futures & Options).
   Equity cash rates align with NSE circulars NSE/FA/64232, 56129, 73061; F&O rates align with
   Finance Act 2026 STT (effective 1 April 2026: 0.05% futures sell, 0.15% options sell premium)
   and Zerodha's published NSE fee schedule (incl. NSE IPFT).
   Strictly DOM-API rendering (safe text nodes only). */
(function () {
  "use strict";

  const DEFAULT_DP_FEE_INR = 15.34; // CDSL Rs 3.50 + Zerodha Rs 9.50 + 18% GST = Rs 15.34/sell scrip
  const PASSIVE_FUND_TER = 0.002;   // 0.20%/yr benchmark NIFTY 500 index fund expense ratio
  const PASSIVE_EXIT_TAX = 0.125 * 1.04; // 13.0% LTCG incl. 4% cess (excl. surcharge & Rs 1.25L exemption)

  const RATES = {
    CNC: {
      label: "Equity Delivery (CNC)",
      legNoun: "Holdings (K stocks)",
      legUnit: "CNC leg",
      ladderCol: "DP Fee Drag",
      brokerageMode: "pct_cap",
      brokeragePct: 0.0,
      brokerageCap: 0.0,
      sttBuyPct: 0.001,         // 0.10% buy
      sttSellPct: 0.001,        // 0.10% sell
      exchangePct: 0.0000307,   // Rs 307/crore per side (NSE txn + IPFT)
      sebiPct: 0.000001,        // Rs 10/crore per side
      stampBuyPct: 0.00015,     // 0.015% buy only
      gstRate: 0.18,            // 18% on (brokerage + exchange + SEBI)
      usesDp: true,
      taxGroup: "CNC",
      ladderSizes: [1000, 2500, 5000, 10000, 20000, 30000, 50000, 100000],
    },
    MIS: {
      label: "Equity Intraday (MIS)",
      legNoun: "Concurrent Positions (K)",
      legUnit: "MIS leg",
      ladderCol: "Brokerage Drag",
      brokerageMode: "pct_cap",
      brokeragePct: 0.0003,     // min(0.03%, Rs 20) per executed order
      brokerageCap: 20.0,
      sttBuyPct: 0.0,
      sttSellPct: 0.00025,      // 0.025% sell only
      exchangePct: 0.0000307,   // Rs 307/crore per side (NSE txn + IPFT)
      sebiPct: 0.000001,        // Rs 10/crore per side
      stampBuyPct: 0.00003,     // 0.003% buy only
      gstRate: 0.18,
      usesDp: false,
      taxGroup: "MIS",
      ladderSizes: [5000, 10000, 25000, 50000, 100000, 200000, 500000, 1000000],
    },
    NFO_FUT: {
      label: "NSE Equity Futures (Apr 2026 STT)",
      legNoun: "Positions / Contracts (K)",
      legUnit: "Futures notional leg",
      ladderCol: "Brokerage Drag",
      brokerageMode: "pct_cap",
      brokeragePct: 0.0003,     // min(0.03%, Rs 20) per executed order
      brokerageCap: 20.0,
      sttBuyPct: 0.0,
      sttSellPct: 0.0005,       // 0.05% sell side (Finance Act 2026, effective Apr 1, 2026)
      exchangePct: 0.0000183,   // 0.00173% NSE txn + 0.00010% IPFT = 0.00183%/side
      sebiPct: 0.000001,        // Rs 10/crore per side
      stampBuyPct: 0.00002,     // 0.002% buy only
      gstRate: 0.18,
      usesDp: false,
      taxGroup: "NFO",
      ladderSizes: [100000, 250000, 500000, 750000, 1000000, 1500000, 2500000, 5000000],
    },
    NFO_OPT: {
      label: "NSE Equity Options (Premium, Apr 2026 STT)",
      legNoun: "Concurrent Option Legs (K)",
      legUnit: "Option premium leg",
      ladderCol: "Flat ₹20 Brok Drag",
      brokerageMode: "flat",
      brokeragePct: 0.0,
      brokerageCap: 20.0,       // Flat Rs 20 per executed order (Rs 40/RT + GST)
      sttBuyPct: 0.0,
      sttSellPct: 0.0015,       // 0.15% sell side on premium (Finance Act 2026, effective Apr 1, 2026)
      exchangePct: 0.0003553,   // 0.03503% NSE txn + 0.00050% IPFT = 0.03553%/side on premium
      sebiPct: 0.000001,        // Rs 10/crore per side on premium
      stampBuyPct: 0.00003,     // 0.003% buy only on premium
      gstRate: 0.18,
      usesDp: false,
      taxGroup: "NFO",
      ladderSizes: [5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000],
    },
  };

  const TAX_MODES = {
    CNC: [
      { value: "STCG", label: "STCG (20.8% incl. 4% cess)", rate: 0.20 * 1.04, desc: "yearly at 20.8% STCG (ITA 2025 s.196)" },
      { value: "LTCG", label: "LTCG (13.0% incl. 4% cess)", rate: 0.125 * 1.04, desc: "yearly at 13.0% LTCG (ITA 2025 s.198)" },
    ],
    MIS: [
      { value: "SLAB30", label: "30% slab (31.2% incl. 4% cess)", rate: 0.30 * 1.04, desc: "yearly at 31.2% speculative slab (ITA 2025 s.66(31) / old s.43(5))" },
      { value: "SLAB20", label: "20% slab (20.8% incl. 4% cess)", rate: 0.20 * 1.04, desc: "yearly at 20.8% speculative slab (ITA 2025 s.66(31) / old s.43(5))" },
      { value: "SLAB15", label: "15% slab (15.6% incl. 4% cess)", rate: 0.15 * 1.04, desc: "yearly at 15.6% speculative slab (ITA 2025 s.66(31) / old s.43(5))" },
      { value: "SLAB10", label: "10% slab (10.4% incl. 4% cess)", rate: 0.10 * 1.04, desc: "yearly at 10.4% speculative slab (ITA 2025 s.66(31) / old s.43(5))" },
      { value: "SLAB0", label: "0% slab (exempt)", rate: 0.0, desc: "at 0% slab (exempt)" },
    ],
    NFO: [
      { value: "SLAB30", label: "30% slab (31.2% non-speculative biz)", rate: 0.30 * 1.04, desc: "yearly at 31.2% non-speculative F&O slab (ITA 2025 s.66(31) / old s.43(5) carve-out)" },
      { value: "SLAB20", label: "20% slab (20.8% non-speculative biz)", rate: 0.20 * 1.04, desc: "yearly at 20.8% non-speculative F&O slab (ITA 2025 s.66(31) / old s.43(5) carve-out)" },
      { value: "SLAB15", label: "15% slab (15.6% non-speculative biz)", rate: 0.15 * 1.04, desc: "yearly at 15.6% non-speculative F&O slab (ITA 2025 s.66(31) / old s.43(5) carve-out)" },
      { value: "SLAB10", label: "10% slab (10.4% non-speculative biz)", rate: 0.10 * 1.04, desc: "yearly at 10.4% non-speculative F&O slab (ITA 2025 s.66(31) / old s.43(5) carve-out)" },
      { value: "SLAB0", label: "0% slab (exempt)", rate: 0.0, desc: "at 0% slab (exempt)" },
    ],
  };

  let lastTaxGroup = null;

  function resolveProduct(raw) {
    return Object.prototype.hasOwnProperty.call(RATES, raw) ? raw : "CNC";
  }

  function parseFiniteInput(id, fallback) {
    const node = document.getElementById(id);
    if (!node) return fallback;
    const raw = String(node.value).trim();
    if (raw === "") return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }

  function syncProductUI(product) {
    const cfg = RATES[product];
    const sel = document.getElementById("calcTaxMode");
    const dpInput = document.getElementById("calcDpFee");
    const dpLabel = document.getElementById("calcDpFeeLabel");
    const stocksLabel = document.getElementById("calcStocksLabel");
    const capitalLabel = document.getElementById("calcCapitalLabel");
    const ladderCol = document.getElementById("ladderSecondCol");
    const opts = TAX_MODES[cfg.taxGroup];

    if (lastTaxGroup !== cfg.taxGroup && sel) {
      const prev = sel.value;
      sel.replaceChildren();
      for (const item of opts) {
        const o = document.createElement("option");
        o.value = item.value;
        o.textContent = item.label;
        sel.appendChild(o);
      }
      sel.value = opts.some((item) => item.value === prev) ? prev : opts[0].value;
      lastTaxGroup = cfg.taxGroup;
    }

    if (capitalLabel) {
      if (product === "NFO_OPT") capitalLabel.textContent = "Total Option Premium Deployed (₹)";
      else if (product === "NFO_FUT") capitalLabel.textContent = "Total Futures Notional Exposure (₹)";
      else capitalLabel.textContent = "Total Capital (₹)";
    }
    if (stocksLabel) stocksLabel.textContent = cfg.legNoun;
    if (dpInput) dpInput.disabled = !cfg.usesDp;
    if (dpLabel) {
      const dpOffNames = { MIS: "MIS intraday", NFO_FUT: "NSE Futures", NFO_OPT: "NSE Options" };
      dpLabel.textContent = cfg.usesDp
        ? "DP Sell Fee / Scrip (₹)"
        : "DP Sell Fee (₹0 for " + (dpOffNames[product] || product) + ")";
    }
    if (ladderCol) ladderCol.textContent = cfg.ladderCol;
  }

  function calcRoundTrip(product, legValue, customDp) {
    const r = RATES[product] || RATES.CNC;
    let brokSide = 0.0;
    if (legValue > 0) {
      if (r.brokerageMode === "flat") {
        brokSide = r.brokerageCap;
      } else if (r.brokerageCap > 0) {
        brokSide = Math.min(legValue * r.brokeragePct, r.brokerageCap);
      } else {
        brokSide = legValue * r.brokeragePct;
      }
    }
    const sttBuy = legValue * r.sttBuyPct;
    const sttSell = legValue * r.sttSellPct;
    const exchSide = legValue * r.exchangePct;
    const sebiSide = legValue * r.sebiPct;
    const stampBuy = legValue * r.stampBuyPct;
    const gstSide = (brokSide + exchSide + sebiSide) * r.gstRate;
    const dpSell = r.usesDp && legValue > 0 ? customDp : 0.0;

    const totalBrokerage = brokSide * 2;
    const totalStt = sttBuy + sttSell;
    const totalExchange = exchSide * 2;
    const totalSebi = sebiSide * 2;
    const totalGst = gstSide * 2;
    const statutory = totalBrokerage + totalStt + totalExchange + totalSebi + stampBuy + totalGst + dpSell;

    return {
      brokerage: totalBrokerage,
      stt: totalStt,
      exchange: totalExchange,
      sebi: totalSebi,
      stamp: stampBuy,
      gst: totalGst,
      dp: dpSell,
      statutoryINR: statutory,
      statutoryBps: legValue > 0 ? (statutory / legValue) * 10000 : 0,
      dpBps: legValue > 0 ? (dpSell / legValue) * 10000 : 0,
      brokerageBps: legValue > 0 ? (totalBrokerage / legValue) * 10000 : 0,
    };
  }

  function formatINR(n, dec) {
    if (!Number.isFinite(n)) return "—";
    return "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function formatSignedPp(n) {
    if (!Number.isFinite(n)) return "—";
    const rounded = Math.abs(n) < 0.005 ? 0 : n;
    const sign = rounded >= 0 ? "+" : "-";
    return sign + Math.abs(rounded).toFixed(2) + " pp/yr";
  }

  function el(tag, cls, txt) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (txt !== undefined) node.textContent = String(txt);
    return node;
  }

  function update() {
    const product = resolveProduct(document.getElementById("calcProduct").value);
    const cfg = RATES[product];
    syncProductUI(product);

    const capital = Math.max(1000, Math.min(1e12, parseFiniteInput("calcCapital", 1000000)));
    const stocks = Math.max(1, Math.min(1000, Math.round(parseFiniteInput("calcStocks", 30))));
    const turnover = Math.max(0, Math.min(10000, parseFiniteInput("calcTurnover", 1.0)));
    const spreadBps = Math.max(0, Math.min(5000, parseFiniteInput("calcSpread", 0)));
    const grossCagrPct = Math.max(0, Math.min(50, parseFiniteInput("calcGrossCagr", 13.0)));
    const years = Math.max(1, Math.min(30, Math.round(parseFiniteInput("calcYears", 20))));
    const dpFee = Math.max(0, Math.min(5000, parseFiniteInput("calcDpFee", DEFAULT_DP_FEE_INR)));

    const opts = TAX_MODES[cfg.taxGroup];
    const selectedMode = document.getElementById("calcTaxMode").value;
    const taxMeta = opts.find((item) => item.value === selectedMode) || opts[0];
    const activeTaxRate = taxMeta.rate;

    const legValue = capital / stocks;
    const rt = calcRoundTrip(product, legValue, dpFee);
    const allInBps = rt.statutoryBps + spreadBps;
    const annualCostDragPct = (allInBps / 100.0) * turnover;
    const annualCostDragDec = annualCostDragPct / 100.0;

    // Benchmark: deferred passive NIFTY 500 index fund (0.20% TER, taxed once on positive exit gain at 13.0%).
    const g = grossCagrPct / 100.0;
    const passiveGrossStep = Math.max(0.01, 1 + g - PASSIVE_FUND_TER);
    const passiveGrossMultiple = Math.pow(passiveGrossStep, years);
    const passiveGain = Math.max(0, passiveGrossMultiple - 1);
    const passiveNetMultiple = passiveGrossMultiple - passiveGain * PASSIVE_EXIT_TAX;
    const passivePreTaxCagr = (passiveGrossStep - 1) * 100.0;
    const passiveNetCagr = (Math.pow(Math.max(0.01, passiveNetMultiple), 1 / years) - 1) * 100.0;
    const passiveTerDragPp = grossCagrPct - passivePreTaxCagr;
    const passiveExitTaxDragPp = Math.max(0, passivePreTaxCagr - passiveNetCagr);

    // Active portfolio paying tax yearly on 100% of positive post-cost return (losses un-refunded).
    const activeZeroCostAfterTax = g > 0 ? g * (1 - activeTaxRate) : g;
    const activePostCostReturn = g - annualCostDragDec;
    const activeAfterTaxAnnual = activePostCostReturn > 0
      ? activePostCostReturn * (1 - activeTaxRate)
      : activePostCostReturn;
    const totalAnnualGap = passiveNetCagr - activeAfterTaxAnnual * 100.0;

    // Exact after-tax additive decomposition: afterTaxCostDragPp + taxTimingWedgePp === totalAnnualGap.
    const afterTaxCostDragPp = (activeZeroCostAfterTax - activeAfterTaxAnnual) * 100.0;
    const taxTimingWedgePp = passiveNetCagr - activeZeroCostAfterTax * 100.0;

    // Exact gross active return needed to match passiveNetCagr after costs and yearly tax (no refund on loss).
    const passiveNetDec = passiveNetCagr / 100.0;
    const reqActiveGrossDec = passiveNetDec > 0
      ? passiveNetDec / Math.max(1e-6, 1 - activeTaxRate) + annualCostDragDec
      : passiveNetDec + annualCostDragDec;
    const excessAlphaNeeded = reqActiveGrossDec * 100.0 - grossCagrPct;

    document.getElementById("outLegSize").textContent = formatINR(legValue, 0);
    document.getElementById("outStatBps").textContent = rt.statutoryBps.toFixed(2) + " bps";
    document.getElementById("outStatSub").textContent = cfg.usesDp
      ? "DP fee alone: " + rt.dpBps.toFixed(2) + " bps (" + formatINR(rt.dp, 2) + "/sell)"
      : "Brokerage alone: " + rt.brokerageBps.toFixed(2) + " bps (" + formatINR(rt.brokerage, 2) + "/RT)";
    document.getElementById("outAllInBps").textContent = allInBps.toFixed(2) + " bps";
    document.getElementById("outAnnualDrag").textContent =
      annualCostDragPct.toFixed(2) + " pp/yr pre-tax drag @ " + turnover.toFixed(2) + " RT/yr";
    document.getElementById("outAlphaNeeded").textContent = formatSignedPp(excessAlphaNeeded);
    document.getElementById("outAlphaSub").textContent =
      "Need " + (reqActiveGrossDec * 100).toFixed(2) + "%/yr gross to match " + passiveNetCagr.toFixed(2) + "%/yr net index fund";

    // Component breakdown table
    const body = document.getElementById("breakdownBody");
    body.replaceChildren();
    const sttLabel = product === "NFO_OPT"
      ? "Securities Transaction Tax (0.15% sell premium, Apr 2026)"
      : product === "NFO_FUT"
        ? "Securities Transaction Tax (0.05% sell notional, Apr 2026)"
        : product === "MIS"
          ? "Securities Transaction Tax (0.025% sell)"
          : "Securities Transaction Tax (0.10% buy + 0.10% sell)";
    const rows = [
      ["Brokerage (both legs)", rt.brokerage, false],
      [sttLabel, rt.stt, false],
      ["NSE Exchange Txn + IPFT", rt.exchange, false],
      ["SEBI Turnover Fee (₹10/cr/side)", rt.sebi, false],
      ["Stamp Duty (buy side only)", rt.stamp, false],
      ["GST (18% on brok + exch + SEBI)", rt.gst, false],
      ["CDSL/Broker DP Fee (sell, incl. GST)", rt.dp, false],
      ["Total Statutory Floor", rt.statutoryINR, true],
      ["Bid-Ask Spread Assumption", legValue * (spreadBps / 10000.0), false],
      ["All-in Round-Trip Friction", rt.statutoryINR + legValue * (spreadBps / 10000.0), true],
    ];
    for (let i = 0; i < rows.length; i++) {
      const [label, amt, isTotal] = rows[i];
      const bps = legValue > 0 ? (amt / legValue) * 10000 : 0;
      const tr = el("tr", isTotal ? "is-total" : "");
      tr.appendChild(el("td", "", label));
      tr.appendChild(el("td", "num", formatINR(amt, 2)));
      tr.appendChild(el("td", "num", bps.toFixed(2) + " bps"));
      body.appendChild(tr);
    }

    // Leg-size ladder table — highlight strictly the single closest bucket.
    const ladderBody = document.getElementById("ladderBody");
    ladderBody.replaceChildren();
    const sizes = cfg.ladderSizes;
    let closestIdx = 0;
    let bestDiff = Math.abs(sizes[0] - legValue);
    for (let i = 1; i < sizes.length; i++) {
      const diff = Math.abs(sizes[i] - legValue);
      if (diff < bestDiff) {
        bestDiff = diff;
        closestIdx = i;
      }
    }
    for (let i = 0; i < sizes.length; i++) {
      const sz = sizes[i];
      const m = calcRoundTrip(product, sz, dpFee);
      const tr = el("tr", i === closestIdx ? "is-win" : "");
      tr.appendChild(el("td", "num", formatINR(sz, 0)));
      const secondColVal = cfg.usesDp ? m.dpBps : m.brokerageBps;
      tr.appendChild(el("td", "num", secondColVal.toFixed(2) + " bps"));
      tr.appendChild(el("td", "num", m.statutoryBps.toFixed(2) + " bps"));
      tr.appendChild(el("td", "num", (m.statutoryBps + spreadBps).toFixed(2) + " bps"));
      tr.appendChild(el("td", "num", formatINR(m.statutoryINR, 2)));
      ladderBody.appendChild(tr);
    }

    const yrLabel = years === 1 ? "1 yr" : years + " yrs";
    const gapRounded = Math.abs(totalAnnualGap) < 0.005 ? 0 : totalAnnualGap;
    const wedgeDisplay = Math.abs(taxTimingWedgePp) < 0.005 ? 0 : taxTimingWedgePp;
    const gapPhrase = gapRounded >= 0
      ? "trails a deferred NIFTY 500 index fund by " + gapRounded.toFixed(2) + " pp/yr"
      : "leads a deferred NIFTY 500 index fund by " + Math.abs(gapRounded).toFixed(2) + " pp/yr";
    const wedgeSigned = (wedgeDisplay >= 0 ? "+" : "-") + Math.abs(wedgeDisplay).toFixed(2);
    const exitTaxNote = years === 1 ? " exit tax (13.0% LTCG rate, assumes >12m hold)" : " exit tax";
    const exemptionNote = cfg.taxGroup === "CNC" ? ", no ₹1.25L exemption, no surcharge" : ", no surcharge";
    const line =
      "Over " + yrLabel + " at " + grossCagrPct.toFixed(1) + "% gross CAGR (taxed " + taxMeta.desc +
      ", assuming 100% annual realization" + exemptionNote + "), the active strategy " +
      gapPhrase + " after tax (" +
      afterTaxCostDragPp.toFixed(2) + " pp/yr after-tax cost drag " +
      (wedgeDisplay >= 0 ? "+ " + wedgeDisplay.toFixed(2) : "- " + Math.abs(wedgeDisplay).toFixed(2)) +
      " pp/yr tax/TER wedge; benchmark fund: " + passiveTerDragPp.toFixed(2) +
      " pp/yr TER + " + passiveExitTaxDragPp.toFixed(2) + " pp/yr" + exitTaxNote + ").";
    document.getElementById("outGapLine").textContent = line;
    const liveNode = document.getElementById("calcLiveStatus");
    if (liveNode) {
      liveNode.textContent =
        cfg.label + " leg " + formatINR(legValue, 0) + ": statutory floor " +
        rt.statutoryBps.toFixed(2) + " bps, all-in " + allInBps.toFixed(2) +
        " bps, excess gross return needed " + formatSignedPp(excessAlphaNeeded) +
        " (wedge " + wedgeSigned + " pp/yr).";
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const ids = ["calcProduct", "calcCapital", "calcStocks", "calcTurnover", "calcSpread", "calcGrossCagr", "calcTaxMode", "calcYears", "calcDpFee"];
    for (const id of ids) {
      const node = document.getElementById(id);
      if (node) {
        node.addEventListener("input", update);
        node.addEventListener("change", update);
      }
    }
    for (const btn of document.querySelectorAll(".preset-chip")) {
      btn.addEventListener("click", () => {
        const prod = btn.getAttribute("data-product");
        const cap = btn.getAttribute("data-cap");
        const k = btn.getAttribute("data-k");
        const rt = btn.getAttribute("data-rt");
        const spr = btn.getAttribute("data-spread");
        if (prod !== null) document.getElementById("calcProduct").value = resolveProduct(prod);
        if (cap !== null) document.getElementById("calcCapital").value = cap;
        if (k !== null) document.getElementById("calcStocks").value = k;
        if (rt !== null) document.getElementById("calcTurnover").value = rt;
        if (spr !== null) document.getElementById("calcSpread").value = spr;
        update();
      });
    }
    update();
  });
})();
