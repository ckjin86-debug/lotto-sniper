/* ============================================================================
 * LOTTO 1ST SNIPER — 분석·생성 엔진 (순수 JavaScript)
 * 기존 Python(analyzers.py / generator.py / optimizer.py / database.py)의
 * 16대 분석법과 5게임 최적화 로직을 브라우저에서 그대로 돌도록 이식.
 * 서버·API 호출 없음. 데이터는 data.js 에 내장.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const TOTAL_COMBOS = 8145060; // C(45,6)

  const PRIMES = new Set([2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43]);
  const SQUARES = new Set([1, 4, 9, 16, 25, 36]);
  const FIBONACCI = new Set([1, 2, 3, 5, 8, 13, 21, 34]);
  const DOUBLES = new Set([11, 22, 33, 44]);
  // OMR 7x7 (1..45): row = (n-1)//7, col = (n-1)%7
  const CORNERS = new Set([1, 2, 7, 8, 6, 13, 14, 36, 37, 43, 44, 42, 45, 35]);

  const METHOD_KEYS = [
    'freq_all', 'recent_hot', 'recent_cold', 'gap_overdue', 'carry_neighbor',
    'ema_momentum', 'markov', 'cooccurrence', 'bayesian', 'ml',
    'nakcheom_zone', 'regression_cycle', 'nine_palace', 'ending_digit_flow',
    'three_split', 'bonus_link',
  ];

  const METHOD_NAMES = {
    freq_all: '전체 출현빈도',
    recent_hot: '최근 핫넘버',
    recent_cold: '최근 콜드(역발상)',
    gap_overdue: '미출현 회귀압력(포아송)',
    carry_neighbor: '이월수·이웃수',
    ema_momentum: 'EMA 모멘텀',
    markov: '마르코프 전이',
    cooccurrence: '궁합수(PMI)',
    bayesian: '베이지안 사후',
    ml: 'ML 시계열 예측(Ridge)',
    nakcheom_zone: '[시중] 낙첨표 경험위험률',
    regression_cycle: '[시중] 다중 회귀수(5~100회)',
    nine_palace: '[시중] 9궁도(디지털루트)',
    ending_digit_flow: '[시중] 끝수 흐름(0~9끝)',
    three_split: '[시중] 3분할 구간회귀',
    bonus_link: '[시중] 보너스 연계전이',
  };

  const DEFAULT_WEIGHTS = {
    freq_all: 10, recent_hot: 11, recent_cold: 0, gap_overdue: 11,
    carry_neighbor: 8, ema_momentum: 7, markov: 9, cooccurrence: 7,
    bayesian: 6, ml: 7, nakcheom_zone: 5, regression_cycle: 5,
    nine_palace: 4, ending_digit_flow: 4, three_split: 3, bonus_link: 3,
  };

  const DEFAULT_FILTERS = {
    sum_min: 95, sum_max: 180, ac_min: 6,
    exclude_extreme_oe: true, exclude_extreme_lh: true,
    max_consec_pairs: 2, max_same_ending: 3, max_empty_zones: 2,
    exclude_split3_empty: false, max_same_palace: 3,
    exclude_hist_5plus: true,
    // 1등 확률 보존 모드에서 쓰는 완화 필터
    preset: 'balanced',
  };

  /* ------------------------------------------------------------------ utils */
  function popcount32(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    x = (x + (x >>> 4)) & 0x0f0f0f0f;
    return (x * 0x01010101) >>> 24;
  }

  function normalize(arr) {
    const n = arr.length;
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < n; i++) { if (arr[i] < mn) mn = arr[i]; if (arr[i] > mx) mx = arr[i]; }
    const out = new Float64Array(n);
    if (mx - mn < 1e-12) { out.fill(50); return out; }
    const k = 100 / (mx - mn);
    for (let i = 0; i < n; i++) out[i] = (arr[i] - mn) * k;
    return out;
  }

  function mean(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s / a.length; }

  function acValue(nums) {
    const s = nums.slice().sort((a, b) => a - b);
    const d = new Set();
    for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) d.add(s[j] - s[i]);
    return d.size - 5;
  }

  function deltaMetrics(nums) {
    const s = nums.slice().sort((a, b) => a - b);
    const deltas = [s[0]];
    for (let i = 0; i < 5; i++) deltas.push(s[i + 1] - s[i]);
    let small = 0, mid = 0, huge = 0;
    for (const d of deltas) {
      if (d >= 1 && d <= 6) small++;
      if (d >= 7 && d <= 14) mid++;
      if (d >= 18) huge++;
    }
    let score = 50;
    if (small >= 2 && small <= 4) score += 22; else if (small === 1 || small === 5) score += 8; else score -= 15;
    if (mid >= 1 && mid <= 3) score += 18;
    score -= huge * 14;
    score += (new Set(deltas).size - 3) * 5;
    return { deltas, delta_max: Math.max.apply(null, deltas), delta_score: Math.round(Math.max(0, Math.min(100, score)) * 10) / 10 };
  }

  function omrMetrics(nums) {
    const rows = nums.map((n) => Math.floor((n - 1) / 7));
    const cols = nums.map((n) => (n - 1) % 7);
    return {
      distinct_rows: new Set(rows).size,
      distinct_cols: new Set(cols).size,
      corner_count: nums.filter((n) => CORNERS.has(n)).length,
      centroid_r: Math.round((mean(rows)) * 100) / 100,
      centroid_c: Math.round((mean(cols)) * 100) / 100,
    };
  }

  /* -------------------------------------------------- 인기도(비인기 지수)
   * 한국 로또 구매자들이 실제로 몰리는 패턴(생일 1~31, 월 1~12, 7의 배수,
   * 연번, 같은 끝수, 세로줄/대각선, 낮은 합계)을 피할수록 지수가 낮다.
   * 100 = 평균적인 조합. 낮을수록 1등 당첨 시 동반 수령인이 적을 가능성이 크다.
   * (판매 데이터가 아니라 패턴 휴리스틱 추정치임)
   */
  function popularityIndex(nums) {
    const s = nums.slice().sort((a, b) => a - b);
    let p = 100;
    const above31 = s.filter((n) => n >= 32).length;
    p *= Math.pow(0.80, above31);                 // 생일 초과 숫자: 인기 급감
    const le12 = s.filter((n) => n <= 12).length;
    p *= Math.pow(1.16, Math.max(0, le12 - 1));    // 월 숫자 쏠림
    const le31 = s.filter((n) => n <= 31).length;
    if (le31 === 6) p *= 1.55;                     // 전부 생일 범위: 최악의 인기
    const mult7 = s.filter((n) => n % 7 === 0).length;
    p *= Math.pow(1.10, Math.max(0, mult7 - 1));   // 7의 배수(행운수)
    // 같은 10단위 구간(세로줄) 몰림
    const col = {}; let colMax = 0;
    for (const n of s) { const c = (n - 1) % 10; col[c] = (col[c] || 0) + 1; if (col[c] > colMax) colMax = col[c]; }
    if (colMax >= 3) p *= 1.12;
    // 연번
    let consec = 0;
    for (let i = 0; i < 5; i++) if (s[i + 1] - s[i] === 1) consec++;
    p *= Math.pow(1.18, consec);                    // 사람은 연번을 좋아한다
    // 같은 끝수
    const end = {}; let endMax = 0;
    for (const n of s) { const e = n % 10; end[e] = (end[e] || 0) + 1; if (end[e] > endMax) endMax = end[e]; }
    if (endMax >= 3) p *= 1.10;
    // 낮은 합계(작은 번호 몰림)
    const sum = s.reduce((a, b) => a + b, 0);
    if (sum < 100) p *= 1.18; else if (sum < 120) p *= 1.07;
    if (sum > 190) p *= 0.93;
    // 등차수열
    const gaps = []; for (let i = 0; i < 5; i++) gaps.push(s[i + 1] - s[i]);
    if (gaps.every((g) => g === gaps[0])) p *= 1.30;
    // OMR 세로줄 3개 이상
    if (omrMetrics(s).distinct_cols <= 3) p *= 1.12;
    p = Math.max(8, Math.min(320, p));
    return Math.round(p * 10) / 10;
  }

  function contrarianScore(nums) {
    const s = nums.slice().sort((a, b) => a - b);
    let score = 50;
    const above31 = s.filter((n) => n >= 32).length;
    score += (above31 - 1.8) * 14;
    const le12 = s.filter((n) => n <= 12).length;
    score -= Math.max(0, le12 - 2) * 10;
    const mult7 = s.filter((n) => n % 7 === 0).length;
    score -= Math.max(0, mult7 - 1) * 7;
    const ac = acValue(s);
    if (ac >= 8) score += 10; else if (ac <= 5) score -= 15;
    return Math.round(Math.max(0, Math.min(100, score)) * 10) / 10;
  }

  /* --------------------------------------------------------- 단일 조합 지표 */
  function evaluateCombo(nums, ctx) {
    const s = nums.slice().sort((a, b) => a - b);
    const total_sum = s.reduce((a, b) => a + b, 0);
    const ac = acValue(s);
    const odd = s.filter((n) => n % 2 === 1).length;
    const low = s.filter((n) => n <= 22).length;
    const zones = [0, 0, 0, 0, 0];
    for (const n of s) zones[Math.min(Math.floor((n - 1) / 10), 4)]++;
    const empty_zones = zones.filter((z) => z === 0).length;
    const split3 = [0, 0, 0];
    for (const n of s) split3[Math.floor((n - 1) / 15)]++;
    const palace = {}; let palaceMax = 0;
    for (const n of s) { const p = ((n - 1) % 9) + 1; palace[p] = (palace[p] || 0) + 1; if (palace[p] > palaceMax) palaceMax = palace[p]; }
    const endings = s.map((n) => n % 10);
    const endCount = {}; let sameMax = 0;
    for (const e of endings) { endCount[e] = (endCount[e] || 0) + 1; if (endCount[e] > sameMax) sameMax = endCount[e]; }
    const samePairs = Object.values(endCount).filter((c) => c >= 2).length;
    let consec = 0;
    for (let i = 0; i < 5; i++) if (s[i + 1] - s[i] === 1) consec++;
    const gaps = []; for (let i = 0; i < 5; i++) gaps.push(s[i + 1] - s[i]);
    const span = s[5] - s[0];
    const gm = mean(gaps);
    let gvar = 0; for (const g of gaps) gvar += (g - gm) * (g - gm);
    const gapStd = Math.round(Math.sqrt(gvar / 5) * 100) / 100;
    const d = deltaMetrics(s);

    let nakcheom = null;
    if (ctx && ctx.currentGaps) { nakcheom = 0; for (const n of s) nakcheom += ctx.currentGaps[n - 1]; }

    let synergy = 0;
    if (ctx && ctx.pmi) {
      let sum = 0, cnt = 0;
      for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) { sum += ctx.pmi[s[i] - 1][s[j] - 1]; cnt++; }
      synergy = Math.round((sum / cnt) * 1000) / 1000;
    }

    let maxHist = 0, hist5plus = 0;
    if (ctx && ctx.drawSets) {
      const set = new Set(s);
      for (const ds of ctx.drawSets) {
        let m = 0;
        for (const n of ds) if (set.has(n)) m++;
        if (m > maxHist) maxHist = m;
        if (m >= 5) hist5plus++;
      }
    }

    return {
      numbers: s, sum: total_sum, ac, odd, even: 6 - odd, odd_even: odd + ':' + (6 - odd),
      low, high: 6 - low, low_high: low + ':' + (6 - low),
      zones, empty_zones, split3, split3_str: split3.join(':'), split3_empty: split3.filter((z) => z === 0).length,
      palace_max: palaceMax, palace_distinct: Object.keys(palace).length,
      ending_sum: endings.reduce((a, b) => a + b, 0), same_ending_max: sameMax, same_ending_pairs: samePairs,
      consec_pairs: consec, span, gap_std: gapStd,
      delta_score: d.delta_score, deltas: d.deltas,
      nakcheom_sum: nakcheom,
      prime_count: s.filter((n) => PRIMES.has(n)).length,
      mult3_count: s.filter((n) => n % 3 === 0).length,
      mult5_count: s.filter((n) => n % 5 === 0).length,
      square_count: s.filter((n) => SQUARES.has(n)).length,
      fib_count: s.filter((n) => FIBONACCI.has(n)).length,
      double_count: s.filter((n) => DOUBLES.has(n)).length,
      omr: omrMetrics(s),
      contrarian_score: contrarianScore(s),
      popularity_index: popularityIndex(s),
      synergy_pmi: synergy,
      max_hist_match: maxHist,
      hist_5plus: hist5plus,
    };
  }

  /* ------------------------------------------------------------ chi-square */
  function gammaln(x) {
    const cof = [76.18009172947146, -86.50532032941677, 24.01409824083091,
      -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
    let y = x, tmp = x + 5.5;
    tmp -= (x + 0.5) * Math.log(tmp);
    let ser = 1.000000000190015;
    for (let j = 0; j < 6; j++) ser += cof[j] / ++y;
    return -tmp + Math.log(2.5066282746310005 * ser / x);
  }
  function gammaP(a, x) { // lower regularized
    if (x < 0 || a <= 0) return 0;
    if (x < a + 1) {
      let ap = a, sum = 1 / a, del = sum;
      for (let n = 0; n < 200; n++) {
        ap += 1; del *= x / ap; sum += del;
        if (Math.abs(del) < Math.abs(sum) * 1e-12) break;
      }
      return sum * Math.exp(-x + a * Math.log(x) - gammaln(a));
    }
    // continued fraction for Q
    let b = x + 1 - a, c = 1e300, d = 1 / b, h = d;
    for (let i = 1; i <= 200; i++) {
      const an = -i * (i - a);
      b += 2;
      d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
      c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 1e-12) break;
    }
    return 1 - Math.exp(-x + a * Math.log(x) - gammaln(a)) * h;
  }
  function chi2PValue(stat, df) { return 1 - gammaP(df / 2, stat / 2); }

  /* --------------------------------------------------------------- 분석 본체 */
  function analyze(draws) {
    const N = draws.length;
    if (N < 20) throw new Error('분석에는 최소 20회차가 필요합니다.');

    const counts = new Float64Array(45);
    const bonusCounts = new Float64Array(45);
    const drawSets = new Array(N);
    const drawArr = new Array(N);
    for (let t = 0; t < N; t++) {
      const nums = draws[t].numbers;
      drawArr[t] = nums;
      drawSets[t] = nums;
      for (const n of nums) counts[n - 1]++;
      bonusCounts[draws[t].bonus - 1]++;
    }

    // 1. 전체 출현빈도 & Z-score
    const expFreq = N * 6 / 45;
    const stdFreq = Math.sqrt(N * (6 / 45) * (39 / 45));
    const zs = new Float64Array(45);
    for (let i = 0; i < 45; i++) zs[i] = (counts[i] - expFreq) / Math.max(stdFreq, 1e-9);
    const sFreq = normalize(counts);

    // 2. 최근 핫/콜드
    const c10 = new Float64Array(45), c30 = new Float64Array(45), c50 = new Float64Array(45), c100 = new Float64Array(45);
    const from10 = Math.max(0, N - 10), from30 = Math.max(0, N - 30), from50 = Math.max(0, N - 50), from100 = Math.max(0, N - 100);
    for (let t = 0; t < N; t++) {
      const nums = drawArr[t];
      for (const n of nums) {
        if (t >= from10) c10[n - 1]++;
        if (t >= from30) c30[n - 1]++;
        if (t >= from50) c50[n - 1]++;
        if (t >= from100) c100[n - 1]++;
      }
    }
    const recentW = new Float64Array(45);
    for (let i = 0; i < 45; i++) recentW[i] = c10[i] * 3 + c30[i] * 2 + c50[i] * 1.2 + c100[i] * 0.6;
    const sHot = normalize(recentW);
    const sCold = normalize(Array.from(recentW, (v) => -v));

    // 3. 미출현 주기 & 포아송 압력
    const curGap = new Float64Array(45), avgGap = new Float64Array(45), maxGap = new Float64Array(45);
    const lastSeenArr = new Int32Array(45).fill(-1);
    for (let t = 0; t < N; t++) for (const n of drawArr[t]) lastSeenArr[n - 1] = t;
    const appearIdx = Array.from({ length: 45 }, () => []);
    for (let t = 0; t < N; t++) for (const n of drawArr[t]) appearIdx[n - 1].push(t);
    for (let i = 0; i < 45; i++) {
      const ap = appearIdx[i];
      if (!ap.length) { curGap[i] = N; avgGap[i] = N; maxGap[i] = N; continue; }
      curGap[i] = (N - 1) - ap[ap.length - 1];
      if (ap.length > 1) {
        let s = 0, mx = 0;
        for (let k = 1; k < ap.length; k++) { const d = ap[k] - ap[k - 1]; s += d; if (d > mx) mx = d; }
        avgGap[i] = s / (ap.length - 1);
        maxGap[i] = mx;
      } else { avgGap[i] = 7.5; maxGap[i] = curGap[i]; }
    }
    const poisson = new Float64Array(45);
    for (let i = 0; i < 45; i++) poisson[i] = 1 - Math.exp(-curGap[i] / Math.max(avgGap[i], 1));
    const sGap = normalize(poisson);

    // 4. 이월수 & 이웃수
    const lastNums = new Set(drawArr[N - 1]);
    const lastBonus = draws[N - 1].bonus;
    let carrySum = 0, neighSum = 0;
    for (let t = 1; t < N; t++) {
      const prev = new Set(drawArr[t - 1]);
      const cur = new Set(drawArr[t]);
      let c = 0; for (const n of prev) if (cur.has(n)) c++;
      carrySum += c;
      const neigh = new Set();
      for (const p of prev) { if (p > 1) neigh.add(p - 1); if (p < 45) neigh.add(p + 1); }
      for (const p of prev) neigh.delete(p);
      let c2 = 0; for (const n of neigh) if (cur.has(n)) c2++;
      neighSum += c2;
    }
    const cnRaw = new Float64Array(45);
    for (let num = 1; num <= 45; num++) {
      if (lastNums.has(num)) cnRaw[num - 1] += 0.85;
      if (lastNums.has(num - 1) || lastNums.has(num + 1)) cnRaw[num - 1] += 1.0;
      if (num === lastBonus) cnRaw[num - 1] += 0.45;
    }
    const sCarry = normalize(cnRaw);

    // 5. EMA 모멘텀
    let emaS = new Float64Array(45), emaL = new Float64Array(45);
    for (let t = 0; t < N; t++) {
      const nums = drawArr[t];
      for (let i = 0; i < 45; i++) {
        const v = nums.indexOf(i + 1) >= 0 ? 1 : 0;
        emaS[i] = 0.3333333333 * v + 0.6666666667 * emaS[i];
        emaL[i] = 0.0645161290 * v + 0.9354838710 * emaL[i];
      }
    }
    const emaDiff = new Float64Array(45);
    for (let i = 0; i < 45; i++) emaDiff[i] = emaS[i] - emaL[i];
    const sEma = normalize(emaDiff);

    // 6. 마르코프 전이
    const trans = Array.from({ length: 45 }, () => new Float64Array(45));
    const prevSums = new Float64Array(45);
    for (let t = 0; t + 1 < N; t++) {
      const a = drawArr[t], b = drawArr[t + 1];
      for (const i of a) { prevSums[i - 1]++; for (const j of b) trans[i - 1][j - 1]++; }
    }
    const markovNext = new Float64Array(45);
    const lastVec = drawArr[N - 1];
    for (const i of lastVec) {
      const row = trans[i - 1], ps = prevSums[i - 1] + 1e-9;
      for (let j = 0; j < 45; j++) markovNext[j] += row[j] / ps;
    }
    for (let j = 0; j < 45; j++) markovNext[j] /= 6;
    const sMarkov = normalize(markovNext);

    // 7. 동반 출현 & PMI
    const cooc = Array.from({ length: 45 }, () => new Float64Array(45));
    for (let t = 0; t < N; t++) {
      const nums = drawArr[t];
      for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) if (a !== b) cooc[nums[a] - 1][nums[b] - 1]++;
    }
    const pi = new Float64Array(45);
    for (let i = 0; i < 45; i++) pi[i] = (counts[i] + 1) / (N + 2);
    const pmi = Array.from({ length: 45 }, () => new Float64Array(45));
    for (let i = 0; i < 45; i++) for (let j = 0; j < 45; j++) {
      if (i === j) { pmi[i][j] = 0; continue; }
      const pij = (cooc[i][j] + 0.1) / (N + 1);
      pmi[i][j] = Math.log2(pij / (pi[i] * pi[j] + 1e-12));
    }
    const synergy = new Float64Array(45);
    for (let i = 0; i < 45; i++) { let s = 0; for (let j = 0; j < 45; j++) if (pmi[i][j] > 0) s += pmi[i][j]; synergy[i] = s; }
    const sCooc = normalize(synergy);

    const pairList = [];
    for (let i = 0; i < 45; i++) for (let j = i + 1; j < 45; j++) pairList.push([i + 1, j + 1, cooc[i][j], Math.round(pmi[i][j] * 1000) / 1000]);
    pairList.sort((x, y) => (y[3] - x[3]) || (y[2] - x[2]));
    const topPairs = pairList.slice(0, 15).map((x) => ({ n1: x[0], n2: x[1], count: x[2], pmi: x[3] }));
    const worstPairs = pairList.slice(-12).reverse().map((x) => ({ n1: x[0], n2: x[1], count: x[2], pmi: x[3] }));

    // 8. 베이지안
    const bayes = new Float64Array(45).fill(20);
    const bw = Math.min(150, N);
    for (let t = N - bw; t < N; t++) {
      const w = 0.5 + (t - (N - bw)) * (1.0 / Math.max(1, bw - 1));
      for (const n of drawArr[t]) bayes[n - 1] += w;
    }
    const sBayes = normalize(bayes);

    // 9. ML (Ridge)
    const sMl = mlScores(drawArr, N);

    // 10. 낙첨표 경험위험률
    const gapTrials = new Float64Array(31), gapHits = new Float64Array(31);
    const runSeen = new Int32Array(45).fill(-1);
    for (let t = 0; t < N; t++) {
      if (t >= 30) {
        for (let i = 0; i < 45; i++) {
          let g = (t - 1) - runSeen[i];
          if (g < 0) g = 0; if (g > 30) g = 30;
          gapTrials[g]++;
          if (drawArr[t].indexOf(i + 1) >= 0) gapHits[g]++;
        }
      }
      for (const n of drawArr[t]) runSeen[n - 1] = t;
    }
    const hazard = new Float64Array(31);
    for (let g = 0; g <= 30; g++) hazard[g] = (gapHits[g] + 1) / (gapTrials[g] + 7.5);
    const nakRaw = new Float64Array(45);
    for (let i = 0; i < 45; i++) nakRaw[i] = hazard[Math.min(Math.floor(curGap[i]), 30)];
    const sNak = normalize(nakRaw);

    // 11. 다중 회귀수
    const regLags = [5, 10, 15, 20, 30, 50, 100];
    const regRaw = new Float64Array(45);
    for (const lag of regLags) {
      if (N > lag + 20) {
        let hit = 0;
        for (let t = lag; t < N; t++) {
          let m = 0;
          const a = drawArr[t], b = drawArr[t - lag];
          for (const n of a) if (b.indexOf(n) >= 0) m++;
          hit += m;
        }
        const hitRate = (hit / (N - lag)) / 6;
        const src = drawArr[N - lag];
        for (const n of src) regRaw[n - 1] += 0.5 + hitRate * 3;
      }
    }
    const sReg = normalize(regRaw);

    // 12. 9궁도
    const palaceIdx = new Int32Array(45);
    for (let i = 0; i < 45; i++) palaceIdx[i] = i % 9;
    const recent15 = new Float64Array(45);
    for (let t = Math.max(0, N - 15); t < N; t++) for (const n of drawArr[t]) recent15[n - 1]++;
    const palRecent = new Float64Array(9);
    for (let i = 0; i < 45; i++) palRecent[palaceIdx[i]] += recent15[i];
    const nineRaw = new Float64Array(45);
    for (let i = 0; i < 45; i++) nineRaw[i] = -palRecent[palaceIdx[i]];
    const sPalace = normalize(nineRaw);

    // 13. 끝수 흐름
    const endIdx = new Int32Array(45);
    for (let i = 0; i < 45; i++) endIdx[i] = (i + 1) % 10;
    const endCounts45 = new Float64Array(10);
    for (let i = 0; i < 45; i++) endCounts45[endIdx[i]]++;
    const endRecent = new Float64Array(10);
    for (let e = 0; e < 10; e++) {
      let s = 0;
      for (let i = 0; i < 45; i++) if (endIdx[i] === e) s += recent15[i];
      endRecent[e] = s / endCounts45[e];
    }
    const endRaw = new Float64Array(45);
    for (let i = 0; i < 45; i++) endRaw[i] = -endRecent[endIdx[i]];
    const sEnd = normalize(endRaw);

    // 14. 3분할 구간회귀
    const split3Idx = new Int32Array(45);
    for (let i = 0; i < 45; i++) split3Idx[i] = Math.floor(i / 15);
    const rec10 = new Float64Array(45);
    for (let t = Math.max(0, N - 10); t < N; t++) for (const n of drawArr[t]) rec10[n - 1]++;
    const split3Recent = new Float64Array(3);
    for (let i = 0; i < 45; i++) split3Recent[split3Idx[i]] += rec10[i];
    const split3Raw = new Float64Array(45);
    for (let i = 0; i < 45; i++) split3Raw[i] = -split3Recent[split3Idx[i]];
    const sSplit = normalize(split3Raw);

    // 15. 보너스 연계 전이
    const bTrans = Array.from({ length: 45 }, () => new Float64Array(45));
    const bSums = new Float64Array(45);
    for (let t = 0; t + 1 < N; t++) {
      const b = draws[t].bonus;
      bSums[b - 1]++;
      for (const n of drawArr[t + 1]) bTrans[b - 1][n - 1]++;
    }
    const bonusRaw = new Float64Array(45);
    const bl = lastBonus - 1;
    for (let j = 0; j < 45; j++) bonusRaw[j] = bTrans[bl][j] / (bSums[bl] + 1e-9);
    const sBonus = normalize(bonusRaw);

    // 16. 카이제곱/엔트로피
    let chi = 0;
    for (let i = 0; i < 45; i++) { const d = counts[i] - expFreq; chi += d * d / expFreq; }
    const chiP = chi2PValue(chi, 44);
    let ent = 0;
    const tot = counts.reduce((a, b) => a + b, 0);
    for (let i = 0; i < 45; i++) { const p = counts[i] / tot; if (p > 0) ent -= p * Math.log2(p); }
    const maxEnt = Math.log2(45);

    // 앙상블 (기본 가중치)
    const wsum = Object.values(DEFAULT_WEIGHTS).reduce((a, b) => a + b, 0);
    const ensemble = new Float64Array(45);
    const vectors = {
      freq_all: sFreq, recent_hot: sHot, recent_cold: sCold, gap_overdue: sGap,
      carry_neighbor: sCarry, ema_momentum: sEma, markov: sMarkov, cooccurrence: sCooc,
      bayesian: sBayes, ml: sMl, nakcheom_zone: sNak, regression_cycle: sReg,
      nine_palace: sPalace, ending_digit_flow: sEnd, three_split: sSplit, bonus_link: sBonus,
    };
    for (const k of METHOD_KEYS) {
      const w = DEFAULT_WEIGHTS[k] / wsum;
      const v = vectors[k];
      for (let i = 0; i < 45; i++) ensemble[i] += w * v[i];
    }
    const sEnsemble = normalize(ensemble);

    // 구조 분포
    const sumHist = {}, acHist = {}, oeHist = {}, lhHist = {}, consecHist = {}, emptyHist = {}, primeHist = {}, endMaxHist = {};
    const zoneTotals = [0, 0, 0, 0, 0];
    for (let t = 0; t < N; t++) {
      const ev = evaluateCombo(drawArr[t], null);
      const sb = Math.floor(ev.sum / 10) * 10;
      sumHist[sb] = (sumHist[sb] || 0) + 1;
      acHist[ev.ac] = (acHist[ev.ac] || 0) + 1;
      oeHist[ev.odd_even] = (oeHist[ev.odd_even] || 0) + 1;
      lhHist[ev.low_high] = (lhHist[ev.low_high] || 0) + 1;
      consecHist[ev.consec_pairs] = (consecHist[ev.consec_pairs] || 0) + 1;
      emptyHist[ev.empty_zones] = (emptyHist[ev.empty_zones] || 0) + 1;
      primeHist[ev.prime_count] = (primeHist[ev.prime_count] || 0) + 1;
      endMaxHist[ev.same_ending_max] = (endMaxHist[ev.same_ending_max] || 0) + 1;
      for (let z = 0; z < 5; z++) zoneTotals[z] += ev.zones[z];
    }

    // 번호별 상세
    const numberStats = [];
    for (let i = 0; i < 45; i++) {
      const n = i + 1;
      numberStats.push({
        num: n,
        total_count: counts[i],
        freq_pct: Math.round((counts[i] / N * 100) * 100) / 100,
        z_score: Math.round(zs[i] * 100) / 100,
        recent_10: c10[i], recent_30: c30[i], recent_50: c50[i],
        current_gap: curGap[i], avg_gap: Math.round(avgGap[i] * 10) / 10, max_gap: maxGap[i],
        poisson_pressure: Math.round(poisson[i] * 1000) / 10,
        palace: ((n - 1) % 9) + 1,
        scores: {
          ensemble: Math.round(sEnsemble[i] * 10) / 10,
          freq_all: Math.round(sFreq[i] * 10) / 10,
          recent_hot: Math.round(sHot[i] * 10) / 10,
          recent_cold: Math.round(sCold[i] * 10) / 10,
          gap_overdue: Math.round(sGap[i] * 10) / 10,
          carry_neighbor: Math.round(sCarry[i] * 10) / 10,
          ema_momentum: Math.round(sEma[i] * 10) / 10,
          markov: Math.round(sMarkov[i] * 10) / 10,
          cooccurrence: Math.round(sCooc[i] * 10) / 10,
          bayesian: Math.round(sBayes[i] * 10) / 10,
          ml: Math.round(sMl[i] * 10) / 10,
          nakcheom_zone: Math.round(sNak[i] * 10) / 10,
          regression_cycle: Math.round(sReg[i] * 10) / 10,
          nine_palace: Math.round(sPalace[i] * 10) / 10,
          ending_digit_flow: Math.round(sEnd[i] * 10) / 10,
          three_split: Math.round(sSplit[i] * 10) / 10,
          bonus_link: Math.round(sBonus[i] * 10) / 10,
        },
        is_prime: PRIMES.has(n), is_corner: CORNERS.has(n),
        omr_row: Math.floor((n - 1) / 7), omr_col: (n - 1) % 7,
      });
    }

    const markovTop = Array.from({ length: 45 }, (_, i) => ({
      num: i + 1, prob: Math.round(markovNext[i] * 10000) / 100, score: Math.round(sMarkov[i] * 10) / 10,
    })).sort((a, b) => b.prob - a.prob).slice(0, 12);

    const omrGrid = [];
    for (let r = 0; r < 7; r++) {
      const row = [];
      for (let c = 0; c < 7; c++) {
        const num = r * 7 + c + 1;
        row.push(num <= 45 ? {
          num, count: counts[num - 1],
          ensemble: Math.round(sEnsemble[num - 1] * 10) / 10, gap: curGap[num - 1],
        } : null);
      }
      omrGrid.push(row);
    }

    const dist = (obj, fmt) => Object.keys(obj).map(Number).sort((a, b) => a - b).map((k) => ({ label: fmt(k), value: k, count: obj[k] }));

    return {
      summary: {
        total_draws: N,
        latest_round: draws[N - 1].round,
        latest_date: draws[N - 1].date,
        latest_numbers: draws[N - 1].numbers,
        latest_bonus: draws[N - 1].bonus,
        chi_square: Math.round(chi * 100) / 100,
        chi_p_value: Math.round(chiP * 10000) / 10000,
        entropy: Math.round(ent * 10000) / 10000,
        max_entropy: Math.round(maxEnt * 10000) / 10000,
        entropy_ratio: Math.round((ent / maxEnt * 100) * 100) / 100,
        avg_carryover: Math.round((carrySum / (N - 1)) * 1000) / 1000,
        avg_neighbor: Math.round((neighSum / (N - 1)) * 1000) / 1000,
        ml_engine: 'Ridge 회귀 (서버 RF+GB 대체)',
      },
      number_stats: numberStats,
      top_pairs: topPairs,
      worst_pairs: worstPairs,
      markov_top: markovTop,
      omr_grid: omrGrid,
      distributions: {
        sum: dist(sumHist, (k) => k + '~' + (k + 9)),
        ac: dist(acHist, (k) => String(k)),
        odd_even: Object.keys(oeHist).sort().map((k) => ({ label: k, count: oeHist[k] })),
        low_high: Object.keys(lhHist).sort().map((k) => ({ label: k, count: lhHist[k] })),
        consec: dist(consecHist, (k) => k + '쌍'),
        empty_zones: dist(emptyHist, (k) => '멸 ' + k + '개'),
        primes: dist(primeHist, (k) => '소수 ' + k + '개'),
        same_ending: dist(endMaxHist, (k) => '최대 ' + k + '개'),
        zone_totals: [
          { label: '1~10', count: zoneTotals[0] }, { label: '11~20', count: zoneTotals[1] },
          { label: '21~30', count: zoneTotals[2] }, { label: '31~40', count: zoneTotals[3] },
          { label: '41~45', count: zoneTotals[4] },
        ],
      },
      _internal: { pmi, current_gaps: curGap, counts, score_vectors: vectors, ensemble: sEnsemble, drawSets, latest: draws[N - 1] },
    };
  }

  function mlScores(drawArr, N) {
    const trainLen = Math.min(50, N - 35);
    if (trainLen < 15) {
      const out = new Float64Array(45);
      for (let t = Math.max(0, N - 20); t < N; t++) for (const n of drawArr[t]) out[n - 1]++;
      return normalize(out);
    }
    const XtX = Array.from({ length: 6 }, () => new Float64Array(6));
    const Xty = new Float64Array(6);
    const fsum = (k, len, n) => { let s = 0; for (let t = k - len; t < k; t++) if (drawArr[t].indexOf(n) >= 0) s++; return s / len; };
    for (let k = N - trainLen; k < N; k++) {
      const prev = drawArr[k - 1];
      for (let n = 1; n <= 45; n++) {
        const x = [fsum(k, 5, n), fsum(k, 15, n), fsum(k, 30, n), prev.indexOf(n) >= 0 ? 1 : 0,
          (prev.indexOf(n - 1) >= 0 || prev.indexOf(n + 1) >= 0) ? 1 : 0, 1];
        const y = drawArr[k].indexOf(n) >= 0 ? 1 : 0;
        for (let a = 0; a < 6; a++) {
          Xty[a] += x[a] * y;
          for (let b = 0; b < 6; b++) XtX[a][b] += x[a] * x[b];
        }
      }
    }
    for (let a = 0; a < 6; a++) XtX[a][a] += 12;
    const w = solve6(XtX, Xty);
    const prev = drawArr[N - 1];
    const pred = new Float64Array(45);
    for (let n = 1; n <= 45; n++) {
      const x = [fsum(N, 5, n), fsum(N, 15, n), fsum(N, 30, n), prev.indexOf(n) >= 0 ? 1 : 0,
        (prev.indexOf(n - 1) >= 0 || prev.indexOf(n + 1) >= 0) ? 1 : 0, 1];
      let v = 0; for (let a = 0; a < 6; a++) v += x[a] * w[a];
      pred[n - 1] = v;
    }
    return normalize(pred);
  }

  function solve6(A, b) {
    const n = 6;
    const M = A.map((row, i) => { const r = Array.from(row); r.push(b[i]); return r; });
    for (let c = 0; c < n; c++) {
      let piv = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      const tmp = M[c]; M[c] = M[piv]; M[piv] = tmp;
      const pv = M[c][c] || 1e-12;
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = M[r][c] / pv;
        for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    return M.map((r, i) => r[n] / (r[i] || 1e-12));
  }

  /* ------------------------------------------------------------- 필터 */
  function passesFilters(nums, filters, ctx) {
    const f = filters || DEFAULT_FILTERS;
    const s = nums;
    let total = 0; for (const n of s) total += n;
    if (total < f.sum_min || total > f.sum_max) return false;
    if (f.ac_min > 0 && acValue(s) < f.ac_min) return false;
    if (f.exclude_extreme_oe) {
      let odd = 0; for (const n of s) if (n % 2 === 1) odd++;
      if (odd === 0 || odd === 6) return false;
    }
    if (f.exclude_extreme_lh) {
      let low = 0; for (const n of s) if (n <= 22) low++;
      if (low === 0 || low === 6) return false;
    }
    let consec = 0;
    for (let i = 0; i < 5; i++) if (s[i + 1] - s[i] === 1) consec++;
    if (consec > f.max_consec_pairs) return false;
    const endC = {};
    let endMax = 0;
    for (const n of s) { const e = n % 10; endC[e] = (endC[e] || 0) + 1; if (endC[e] > endMax) endMax = endC[e]; }
    if (endMax > f.max_same_ending) return false;
    const zones = [0, 0, 0, 0, 0];
    for (const n of s) zones[Math.min(Math.floor((n - 1) / 10), 4)]++;
    let empty = 0; for (const z of zones) if (z === 0) empty++;
    if (empty > f.max_empty_zones) return false;
    if (f.exclude_split3_empty) {
      const sp = [0, 0, 0];
      for (const n of s) sp[Math.floor((n - 1) / 15)]++;
      if (sp[0] === 0 || sp[1] === 0 || sp[2] === 0) return false;
    }
    if (f.max_same_palace && f.max_same_palace < 6) {
      const pal = {};
      for (const n of s) {
        const p = ((n - 1) % 9) + 1;
        pal[p] = (pal[p] || 0) + 1;
        if (pal[p] > f.max_same_palace) return false;
      }
    }
    if (f.exclude_hist_5plus && ctx && ctx.histCheck) {
      if (ctx.histCheck(s)) return false;
    }
    return true;
  }

  /** 역대 당첨 조합과 5개 이상 일치하는지 빠르게 검사하는 함수 생성 */
  function buildHistChecker(drawArr) {
    const n = drawArr.length;
    const loMasks = new Int32Array(n), hiMasks = new Int32Array(n);
    for (let t = 0; t < n; t++) {
      let lo = 0, hi = 0;
      for (const v of drawArr[t]) {
        if (v <= 32) lo |= (1 << (v - 1));
        else hi |= (1 << (v - 33));
      }
      loMasks[t] = lo; hiMasks[t] = hi;
    }
    return function (nums) {
      let lo = 0, hi = 0;
      for (const v of nums) {
        if (v <= 32) lo |= (1 << (v - 1));
        else hi |= (1 << (v - 33));
      }
      for (let t = 0; t < n; t++) {
        if (popcount32(lo & loMasks[t]) + popcount32(hi & hiMasks[t]) >= 5) return true;
      }
      return false;
    };
  }

  /* -------------------------------------------------------- 번호 확률/적합도 */
  function buildNumberProbs(scoreVectors, weights, excluded, temperature) {
    const combined = new Float64Array(45);
    let wsum = 0;
    for (const k of METHOD_KEYS) {
      const w = Number(weights[k] || 0);
      if (w <= 0) continue;
      const v = scoreVectors[k];
      for (let i = 0; i < 45; i++) combined[i] += w * v[i];
      wsum += w;
    }
    if (wsum <= 0) combined.fill(50); else for (let i = 0; i < 45; i++) combined[i] /= wsum;
    const m = mean(combined);
    let sd = 0; for (let i = 0; i < 45; i++) sd += (combined[i] - m) * (combined[i] - m);
    sd = Math.sqrt(sd / 45);
    const temp = temperature || 0.75;
    const probs = new Float64Array(45);
    let total = 0;
    for (let i = 0; i < 45; i++) {
      const z = (combined[i] - m) / (Math.max(sd, 1) / temp);
      const v = Math.exp(Math.max(-4, Math.min(4, z)));
      probs[i] = excluded.has(i + 1) ? 0 : v;
      total += probs[i];
    }
    if (total <= 0) throw new Error('제외수가 너무 많아 번호를 생성할 수 없습니다.');
    for (let i = 0; i < 45; i++) probs[i] /= total;
    return { combined, probs };
  }

  function comboFitness(nums, combined, pmi, strategy) {
    let base = 0;
    for (const n of nums) base += combined[n - 1];
    base /= 6;
    let syn = 0, cnt = 0;
    if (pmi) {
      for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) { syn += pmi[nums[i] - 1][nums[j] - 1]; cnt++; }
      syn = (syn / cnt) * 15;
    }
    if (strategy === 'contrarian_jackpot') {
      const contra = contrarianScore(nums);
      return 0.45 * base + 0.45 * contra + 0.10 * syn;
    }
    if (strategy === 'delta_system') {
      return 0.45 * base + 0.45 * deltaMetrics(nums).delta_score + 0.10 * syn;
    }
    return 0.80 * base + 0.20 * (50 + syn);
  }

  /** 가중치 비복원 추출 */
  function weightedSample(available, probs, k, out) {
    const pool = available.slice();
    const w = pool.map((n) => probs[n - 1]);
    let total = w.reduce((a, b) => a + b, 0);
    for (let pick = 0; pick < k && pool.length; pick++) {
      let r = Math.random() * total;
      let idx = pool.length - 1;
      for (let i = 0; i < pool.length; i++) { r -= w[i]; if (r <= 0) { idx = i; break; } }
      out.push(pool[idx]);
      total -= w[idx];
      pool[idx] = pool[pool.length - 1]; w[idx] = w[w.length - 1];
      pool.pop(); w.pop();
      if (total <= 1e-12) {
        while (out.length < k && pool.length) { const j = Math.floor(Math.random() * pool.length); out.push(pool[j]); pool.splice(j, 1); }
        break;
      }
    }
    return out;
  }

  function selectOrthogonal(candidates, numGames, fixedCount, diversityWeight) {
    if (!candidates.length) return [];
    const uniq = new Map();
    for (const [nums, fit] of candidates) {
      const key = nums.join(',');
      if (!uniq.has(key) || uniq.get(key)[1] < fit) uniq.set(key, [nums, fit]);
    }
    const pool = Array.from(uniq.values()).sort((a, b) => b[1] - a[1]);
    const selected = [pool[0][0]];
    const used = {};
    for (const n of selected[0]) used[n] = 1;
    while (selected.length < numGames && pool.length > selected.length) {
      let best = null, bestVal = -1e18;
      const limit = Math.min(pool.length, 900);
      for (let i = 0; i < limit; i++) {
        const nums = pool[i][0];
        if (selected.some((s) => s === nums)) continue;
        let overlap = 0;
        for (const n of nums) overlap += used[n] || 0;
        overlap = Math.max(0, overlap - fixedCount * selected.length);
        let maxPair = 0;
        for (const s of selected) {
          let ov = 0;
          for (const n of nums) if (s.indexOf(n) >= 0) ov++;
          if (ov > maxPair) maxPair = ov;
        }
        const val = pool[i][1] - diversityWeight * overlap - (maxPair >= 3 + fixedCount ? 15 : 0);
        if (val > bestVal) { bestVal = val; best = nums; }
      }
      if (!best) break;
      selected.push(best);
      for (const n of best) used[n] = (used[n] || 0) + 1;
    }
    return selected;
  }

  function geneticCandidates(combined, pmi, probs, fixed, excluded, filters, ctx, strategy) {
    const available = [];
    for (let n = 1; n <= 45; n++) if (!excluded.has(n) && fixed.indexOf(n) < 0) available.push(n);
    const need = 6 - fixed.length;
    const popSize = 240;
    let population = [];
    let attempts = 0;
    while (population.length < popSize && attempts < 6000) {
      attempts++;
      const pick = weightedSample(available, probs, need, []);
      const combo = fixed.concat(pick).sort((a, b) => a - b);
      if (passesFilters(combo, filters, ctx)) population.push(combo);
    }
    if (population.length < 20) return population.map((c) => [c, comboFitness(c, combined, pmi, strategy)]);
    for (let gen = 0; gen < 10; gen++) {
      const scored = population.map((c) => [c, comboFitness(c, combined, pmi, strategy)]);
      scored.sort((a, b) => b[1] - a[1]);
      const elites = scored.slice(0, Math.floor(popSize / 3)).map((x) => x[0]);
      const next = elites.slice();
      let guard = 0;
      while (next.length < popSize && guard < 2500) {
        guard++;
        const p1 = elites[Math.floor(Math.random() * elites.length)];
        const p2 = elites[Math.floor(Math.random() * elites.length)];
        const union = Array.from(new Set(p1.concat(p2))).filter((n) => fixed.indexOf(n) < 0);
        if (union.length < need) continue;
        const child = [];
        const pool = union.slice();
        while (child.length < need && pool.length) {
          const j = Math.floor(Math.random() * pool.length);
          child.push(pool[j]); pool.splice(j, 1);
        }
        if (Math.random() < 0.25 && need > 0) {
          const mi = Math.floor(Math.random() * need);
          const mutPool = available.filter((n) => child.indexOf(n) < 0);
          if (mutPool.length) child[mi] = mutPool[Math.floor(Math.random() * mutPool.length)];
        }
        const combo = fixed.concat(child).sort((a, b) => a - b);
        if (passesFilters(combo, filters, ctx)) next.push(combo);
      }
      population = next;
    }
    return population.map((c) => [c, comboFitness(c, combined, pmi, strategy)]);
  }

  function generateGames(opts) {
    const analysis = opts.analysis;
    const draws = opts.draws;
    const strategy = opts.strategy || 'orthogonal_ensemble';
    const numGames = Math.max(1, Math.min(20, opts.numGames || 5));
    const weights = Object.assign({}, DEFAULT_WEIGHTS, opts.weights || {});
    const filters = Object.assign({}, DEFAULT_FILTERS, opts.filters || {});
    const fixed = Array.from(new Set((opts.fixed || []).filter((n) => n >= 1 && n <= 45))).sort((a, b) => a - b);
    const excluded = new Set((opts.excluded || []).filter((n) => n >= 1 && n <= 45 && fixed.indexOf(n) < 0));
    if (fixed.length > 5) throw new Error('고정수는 최대 5개까지 선택할 수 있습니다.');
    if (45 - excluded.size < 6) throw new Error('제외수가 너무 많습니다. 최소 6개 이상이 남아야 합니다.');

    const sv = analysis._internal.score_vectors;
    const pmi = analysis._internal.pmi;
    const ctx = { pmi, currentGaps: analysis._internal.current_gaps, drawSets: analysis._internal.drawSets, histCheck: buildHistChecker(draws.map((d) => d.numbers)) };

    let combined, probs;
    if (strategy === 'pure_filtered_random') {
      combined = new Float64Array(45).fill(50);
      probs = new Float64Array(45);
      let t = 0;
      for (let i = 0; i < 45; i++) { probs[i] = excluded.has(i + 1) ? 0 : 1; t += probs[i]; }
      for (let i = 0; i < 45; i++) probs[i] /= t;
    } else {
      const temp = strategy === 'anchor_sniper' ? 0.85 : 0.70;
      const bp = buildNumberProbs(sv, weights, excluded, temp);
      combined = bp.combined; probs = bp.probs;
    }

    let effFixed = fixed.slice();
    let autoAnchors = [];
    if (strategy === 'anchor_sniper' && effFixed.length === 0) {
      const ranked = Array.from({ length: 45 }, (_, i) => i + 1).filter((n) => !excluded.has(n))
        .sort((a, b) => combined[b - 1] - combined[a - 1]);
      effFixed = ranked.slice(0, 2).sort((a, b) => a - b);
      autoAnchors = effFixed.slice();
    }

    const available = [];
    for (let n = 1; n <= 45; n++) if (!excluded.has(n) && effFixed.indexOf(n) < 0) available.push(n);
    const need = 6 - effFixed.length;

    let candidates = [];
    if (strategy === 'genetic_evolution') {
      candidates = geneticCandidates(combined, pmi, probs, effFixed, excluded, filters, ctx, strategy);
    } else {
      const targetPool = strategy === 'coverage_wheel' ? 2400 : 1500;
      const maxAttempts = 16000;
      let attempts = 0;
      while (candidates.length < targetPool && attempts < maxAttempts) {
        attempts++;
        const pick = weightedSample(available, probs, need, []);
        const combo = effFixed.concat(pick).sort((a, b) => a - b);
        if (passesFilters(combo, filters, ctx)) candidates.push([combo, comboFitness(combo, combined, pmi, strategy)]);
      }
    }

    let relaxedWarning = false;
    if (candidates.length < numGames) {
      relaxedWarning = true;
      for (let i = 0; i < 400; i++) {
        const pick = weightedSample(available, probs, need, []);
        const combo = effFixed.concat(pick).sort((a, b) => a - b);
        candidates.push([combo, comboFitness(combo, combined, pmi, strategy)]);
      }
    }

    let divWeight = 35;
    if (strategy === 'coverage_wheel') divWeight = 80;
    else if (strategy === 'anchor_sniper' || strategy === 'genetic_evolution') divWeight = 22;

    const selected = selectOrthogonal(candidates, numGames, effFixed.length, divWeight);

    const covered = Array.from(new Set(selected.flat())).sort((a, b) => a - b);
    const games = selected.map((g, idx) => {
      const ev = evaluateCombo(g, ctx);
      ev.game_index = idx + 1;
      ev.fitness = Math.round(comboFitness(g, combined, pmi, strategy) * 10) / 10;
      return ev;
    });

    return {
      strategy,
      games,
      portfolio: {
        game_count: games.length,
        cost_krw: games.length * 1000,
        unique_numbers_covered: covered.length,
        coverage_pct_of_45: Math.round(covered.length / 45 * 1000) / 10,
        covered_numbers: covered,
        fixed_numbers: effFixed,
        auto_anchors: autoAnchors,
        excluded_numbers: Array.from(excluded).sort((a, b) => a - b),
        relaxed_warning: relaxedWarning,
        unique_combos: new Set(games.map((g) => g.numbers.join(','))).size,
      },
    };
  }

  /* --------------------------------------------------- 필터 백테스트 / 조합 검증 */
  function runFilterBacktest(draws, filters, mcSamples) {
    const f = Object.assign({}, DEFAULT_FILTERS, filters || {});
    const struct = Object.assign({}, f, { exclude_hist_5plus: false });
    const n = draws.length;
    let survived = 0, recent100 = 0;
    const fail = { sum: 0, ac: 0, oe: 0, lh: 0, consec: 0, ending: 0, empty_zone: 0 };
    for (let t = 0; t < n; t++) {
      const nums = draws[t].numbers;
      let ok = true;
      const total = nums.reduce((a, b) => a + b, 0);
      if (total < struct.sum_min || total > struct.sum_max) { fail.sum++; ok = false; }
      if (acValue(nums) < struct.ac_min) { fail.ac++; ok = false; }
      if (struct.exclude_extreme_oe) {
        const odd = nums.filter((x) => x % 2 === 1).length;
        if (odd === 0 || odd === 6) { fail.oe++; ok = false; }
      }
      if (struct.exclude_extreme_lh) {
        const low = nums.filter((x) => x <= 22).length;
        if (low === 0 || low === 6) { fail.lh++; ok = false; }
      }
      let consec = 0; for (let i = 0; i < 5; i++) if (nums[i + 1] - nums[i] === 1) consec++;
      if (consec > struct.max_consec_pairs) { fail.consec++; ok = false; }
      const ec = {}; let em = 0;
      for (const x of nums) { ec[x % 10] = (ec[x % 10] || 0) + 1; if (ec[x % 10] > em) em = ec[x % 10]; }
      if (em > struct.max_same_ending) { fail.ending++; ok = false; }
      const z = [0, 0, 0, 0, 0];
      for (const x of nums) z[Math.min(Math.floor((x - 1) / 10), 4)]++;
      if (z.filter((v) => v === 0).length > struct.max_empty_zones) { fail.empty_zone++; ok = false; }
      if (ok) { survived++; if (t >= n - 100) recent100++; }
    }

    const samples = mcSamples || 25000;
    let pass = 0;
    for (let i = 0; i < samples; i++) {
      const pick = [];
      const pool = [];
      for (let k = 1; k <= 45; k++) pool.push(k);
      for (let k = 0; k < 6; k++) { const j = Math.floor(Math.random() * pool.length); pick.push(pool[j]); pool.splice(j, 1); }
      pick.sort((a, b) => a - b);
      if (passesFilters(pick, struct, null)) pass++;
    }
    const survival = survived / Math.max(n, 1) * 100;
    const spacePass = pass / samples * 100;
    return {
      total_draws: n,
      survived_draws: survived,
      survival_rate_pct: Math.round(survival * 100) / 100,
      recent_100_survival_pct: Math.round((recent100 / Math.min(100, n) * 100) * 10) / 10,
      space_pass_rate_pct: Math.round(spacePass * 100) / 100,
      compression_rate_pct: Math.round((100 - spacePass) * 100) / 100,
      remaining_combos: Math.round(TOTAL_COMBOS * spacePass / 100),
      density_lift: Math.round((survival / Math.max(spacePass, 0.01)) * 1000) / 1000,
      failed_reasons: fail,
    };
  }

  function checkCombo(nums, draws, analysis) {
    const s = nums.slice().sort((a, b) => a - b);
    const ev = evaluateCombo(s, { pmi: analysis._internal.pmi, currentGaps: analysis._internal.current_gaps, drawSets: analysis._internal.drawSets });
    const rankCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const topHits = [];
    const set = new Set(s);
    for (const d of draws) {
      let m = 0;
      for (const n of d.numbers) if (set.has(n)) m++;
      const bonus = set.has(d.bonus);
      let rank = 0;
      if (m === 6) rank = 1; else if (m === 5 && bonus) rank = 2; else if (m === 5) rank = 3;
      else if (m === 4) rank = 4; else if (m === 3) rank = 5;
      if (rank) {
        rankCounts[rank]++;
        if (rank <= 3) topHits.push({ round_no: d.round, draw_date: d.date, rank, winning: d.numbers, bonus: d.bonus });
      }
    }
    ev.history_simulation = { total_rounds: draws.length, rank_counts: rankCounts, top_hits: topHits.slice(-10).reverse() };
    return ev;
  }

  /* --------------------------------------------- 포트폴리오 확률(몬테카를로)
   * 45개 중 6개를 무작위로 뽑았을 때 5게임 중 최고 성적 분포.
   * 조합 선택과 무관하게 '티켓 수'가 확률을 정한다는 사실을 눈으로 확인시켜 준다.
   */
  function portfolioOdds(games, samples) {
    const N = samples || 120000;
    const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    const any3 = { hit: 0 }, any4 = { hit: 0 }, any5 = { hit: 0 };
    const pool = [];
    for (let k = 1; k <= 45; k++) pool.push(k);
    for (let i = 0; i < N; i++) {
      const draw = [];
      const p = pool.slice();
      for (let k = 0; k < 6; k++) { const j = Math.floor(Math.random() * p.length); draw.push(p[j]); p.splice(j, 1); }
      let best = 0, m3 = false, m4 = false, m5 = false;
      for (const g of games) {
        let m = 0;
        for (const n of g) if (draw.indexOf(n) >= 0) m++;
        if (m >= 3) m3 = true;
        if (m >= 4) m4 = true;
        if (m >= 5) m5 = true;
        if (m > best) best = m;
      }
      counts[best]++;
      if (m3) any3.hit++;
      if (m4) any4.hit++;
      if (m5) any5.hit++;
    }
    return {
      samples: N,
      best: counts,
      p3plus: any3.hit / N, p4plus: any4.hit / N, p5plus: any5.hit / N, p6: counts[6] / N,
    };
  }

  /** 5게임의 번호 중복 구조 (1등 확률은 티켓 수로만 결정됨을 보여주는 지표) */
  function portfolioStructure(games) {
    const uniq = new Set(games.map((g) => g.join(','))).size;
    let pairs = 0, pairSum = 0;
    for (let i = 0; i < games.length; i++) for (let j = i + 1; j < games.length; j++) {
      let ov = 0; for (const n of games[i]) if (games[j].indexOf(n) >= 0) ov++;
      pairSum += ov; pairs++;
    }
    return {
      unique_combos: uniq,
      duplicate_waste: games.length - uniq,
      avg_overlap: pairs ? Math.round(pairSum / pairs * 100) / 100 : 0,
      max_overlap: (() => {
        let mx = 0;
        for (let i = 0; i < games.length; i++) for (let j = i + 1; j < games.length; j++) {
          let ov = 0; for (const n of games[i]) if (games[j].indexOf(n) >= 0) ov++;
          if (ov > mx) mx = ov;
        }
        return mx;
      })(),
    };
  }

  /** 입력 게임 수에 따른 1등 확률 (조합 선택과 무관) */
  function firstPrizeOdds(numGames) {
    const distinct = Math.max(1, Math.min(20, numGames));
    return { games: distinct, combos: distinct, oneIn: Math.round(TOTAL_COMBOS / distinct), pct: (distinct / TOTAL_COMBOS * 100) };
  }

  /* ---------------------------------------------------- 워크포워드 & 최적화 */
  function computeWalkforward(drawArr, bonusArr, startIdx) {
    const n = drawArr.length;
    const start = Math.max(110, Math.min(startIdx, n - 1));
    const W = n - start;
    const M = METHOD_KEYS.length;
    const tensor = new Float64Array(W * M * 45);
    const actual = Array.from({ length: W }, () => new Uint8Array(45));
    for (let t = start; t < n; t++) for (const v of drawArr[t]) actual[t - start][v - 1] = 1;

    const cum = new Float64Array(45);
    const cooc = Array.from({ length: 45 }, () => new Float64Array(45));
    const trans = Array.from({ length: 45 }, () => new Float64Array(45));
    const prevSums = new Float64Array(45);
    const bTrans = Array.from({ length: 45 }, () => new Float64Array(45));
    const bSums = new Float64Array(45);
    const emaS = new Float64Array(45), emaL = new Float64Array(45);
    const lastSeen = new Int32Array(45).fill(-10);
    const gapSum = new Float64Array(45), gapCnt = new Float64Array(45);
    const gapTrials = new Float64Array(31), gapHits = new Float64Array(31);

    for (let t = 0; t < start; t++) {
      if (t >= 30) {
        for (let i = 0; i < 45; i++) {
          let g = (t - 1) - lastSeen[i]; if (g < 0) g = 0; if (g > 30) g = 30;
          gapTrials[g]++; if (drawArr[t].indexOf(i + 1) >= 0) gapHits[g]++;
        }
      }
      for (let i = 0; i < 45; i++) {
        emaS[i] = 0.3333333333 * (drawArr[t].indexOf(i + 1) >= 0 ? 1 : 0) + 0.6666666667 * emaS[i];
        emaL[i] = 0.0645161290 * (drawArr[t].indexOf(i + 1) >= 0 ? 1 : 0) + 0.9354838710 * emaL[i];
      }
      for (const v of drawArr[t]) { cum[v - 1]++; }
      for (const a of drawArr[t]) for (const b of drawArr[t]) if (a !== b) cooc[a - 1][b - 1]++;
      if (t > 0) {
        for (const a of drawArr[t - 1]) { prevSums[a - 1]++; for (const b of drawArr[t]) trans[a - 1][b - 1]++; }
        const pb = bonusArr[t - 1];
        bSums[pb - 1]++;
        for (const b of drawArr[t]) bTrans[pb - 1][b - 1]++;
      }
      for (const v of drawArr[t]) {
        if (lastSeen[v - 1] >= 0) { gapSum[v - 1] += t - lastSeen[v - 1]; gapCnt[v - 1]++; }
        lastSeen[v - 1] = t;
      }
    }

    const palaceIdx = new Int32Array(45); for (let i = 0; i < 45; i++) palaceIdx[i] = i % 9;
    const endIdx = new Int32Array(45); for (let i = 0; i < 45; i++) endIdx[i] = (i + 1) % 10;
    const endCounts45 = new Float64Array(10);
    for (let i = 0; i < 45; i++) endCounts45[endIdx[i]]++;
    const split3Idx = new Int32Array(45); for (let i = 0; i < 45; i++) split3Idx[i] = Math.floor(i / 15);
    const regLags = [5, 10, 15, 20, 30, 50, 100];
    const tmp = new Float64Array(45);

    for (let step = 0; step < W; step++) {
      const t = start + step;
      const base = step * M * 45;
      const setScore = (mIdx, vec) => { tensor.set(vec, base + mIdx * 45); };

      setScore(0, normalize(cum));

      const c10 = new Float64Array(45), c30 = new Float64Array(45), c50 = new Float64Array(45), c100 = new Float64Array(45);
      for (let k = t - 10; k < t; k++) for (const v of drawArr[k]) c10[v - 1]++;
      for (let k = t - 30; k < t; k++) for (const v of drawArr[k]) c30[v - 1]++;
      for (let k = t - 50; k < t; k++) for (const v of drawArr[k]) c50[v - 1]++;
      for (let k = Math.max(0, t - 100); k < t; k++) for (const v of drawArr[k]) c100[v - 1]++;
      const rw = new Float64Array(45);
      for (let i = 0; i < 45; i++) rw[i] = c10[i] * 3 + c30[i] * 2 + c50[i] * 1.2 + c100[i] * 0.6;
      setScore(1, normalize(rw));
      setScore(2, normalize(Array.from(rw, (v) => -v)));

      const curGap = new Float64Array(45);
      for (let i = 0; i < 45; i++) curGap[i] = (t - 1) - lastSeen[i];
      const avgG = new Float64Array(45);
      for (let i = 0; i < 45; i++) avgG[i] = gapCnt[i] > 0 ? gapSum[i] / gapCnt[i] : 7.5;
      for (let i = 0; i < 45; i++) tmp[i] = 1 - Math.exp(-curGap[i] / Math.max(avgG[i], 1));
      setScore(3, normalize(tmp));

      const prev = drawArr[t - 1];
      const cn = new Float64Array(45);
      for (const v of prev) { cn[v - 1] += 0.85; }
      for (const v of prev) { if (v > 1) cn[v - 2] += 1; if (v < 45) cn[v] += 1; }
      cn[bonusArr[t - 1] - 1] += 0.45;
      setScore(4, normalize(cn));

      const emaDiff = new Float64Array(45);
      for (let i = 0; i < 45; i++) emaDiff[i] = emaS[i] - emaL[i];
      setScore(5, normalize(emaDiff));

      const mk = new Float64Array(45);
      for (const a of prev) {
        const row = trans[a - 1], ps = prevSums[a - 1] + 1e-9;
        for (let j = 0; j < 45; j++) mk[j] += row[j] / ps;
      }
      for (let j = 0; j < 45; j++) mk[j] /= 6;
      setScore(6, normalize(mk));

      const p_i = new Float64Array(45);
      for (let i = 0; i < 45; i++) p_i[i] = (cum[i] + 1) / (t + 2);
      const syn = new Float64Array(45);
      for (let i = 0; i < 45; i++) {
        let s = 0;
        for (let j = 0; j < 45; j++) {
          if (i === j) continue;
          const pij = (cooc[i][j] + 0.1) / (t + 1);
          const v = Math.log2(pij / (p_i[i] * p_i[j] + 1e-12));
          if (v > 0) s += v;
        }
        syn[i] = s;
      }
      setScore(7, normalize(syn));

      const bayes = new Float64Array(45).fill(20);
      const bw = Math.min(150, t);
      for (let k = t - bw; k < t; k++) {
        const w = 0.5 + (k - (t - bw)) * (1.0 / Math.max(1, bw - 1));
        for (const v of drawArr[k]) bayes[v - 1] += w;
      }
      setScore(8, normalize(bayes));

      setScore(9, fastRidge(drawArr, t));

      const haz = new Float64Array(31);
      for (let g = 0; g <= 30; g++) haz[g] = (gapHits[g] + 1) / (gapTrials[g] + 7.5);
      for (let i = 0; i < 45; i++) tmp[i] = haz[Math.min(30, Math.max(0, Math.floor(curGap[i])))];
      setScore(10, normalize(tmp));

      const reg = new Float64Array(45);
      for (const lag of regLags) if (t > lag) for (const v of drawArr[t - lag]) reg[v - 1]++;
      setScore(11, normalize(reg));

      const rec15 = new Float64Array(45);
      for (let k = t - 15; k < t; k++) for (const v of drawArr[k]) rec15[v - 1]++;
      const palRec = new Float64Array(9);
      for (let i = 0; i < 45; i++) palRec[palaceIdx[i]] += rec15[i];
      for (let i = 0; i < 45; i++) tmp[i] = -palRec[palaceIdx[i]];
      setScore(12, normalize(tmp));

      const endRec = new Float64Array(10);
      for (let e = 0; e < 10; e++) { let s = 0; for (let i = 0; i < 45; i++) if (endIdx[i] === e) s += rec15[i]; endRec[e] = s / endCounts45[e]; }
      for (let i = 0; i < 45; i++) tmp[i] = -endRec[endIdx[i]];
      setScore(13, normalize(tmp));

      const sp3 = new Float64Array(3);
      for (let i = 0; i < 45; i++) sp3[split3Idx[i]] += c10[i];
      for (let i = 0; i < 45; i++) tmp[i] = -sp3[split3Idx[i]];
      setScore(14, normalize(tmp));

      const pb = bonusArr[t - 1] - 1;
      const bl = new Float64Array(45);
      for (let j = 0; j < 45; j++) bl[j] = bTrans[pb][j] / (bSums[pb] + 1e-9);
      setScore(15, normalize(bl));

      // 상태 업데이트
      for (let i = 0; i < 45; i++) {
        let g = Math.min(30, Math.max(0, Math.floor(curGap[i])));
        gapTrials[g]++;
        if (drawArr[t].indexOf(i + 1) >= 0) gapHits[g]++;
      }
      for (const v of drawArr[t]) cum[v - 1]++;
      for (const a of drawArr[t]) for (const b of drawArr[t]) if (a !== b) cooc[a - 1][b - 1]++;
      for (const a of prev) { prevSums[a - 1]++; for (const b of drawArr[t]) trans[a - 1][b - 1]++; }
      bSums[pb]++;
      for (const b of drawArr[t]) bTrans[pb][b - 1]++;
      for (let i = 0; i < 45; i++) {
        const v = drawArr[t].indexOf(i + 1) >= 0 ? 1 : 0;
        emaS[i] = 0.3333333333 * v + 0.6666666667 * emaS[i];
        emaL[i] = 0.0645161290 * v + 0.9354838710 * emaL[i];
      }
      for (const v of drawArr[t]) {
        if (lastSeen[v - 1] >= 0) { gapSum[v - 1] += t - lastSeen[v - 1]; gapCnt[v - 1]++; }
        lastSeen[v - 1] = t;
      }
    }

    return { tensor, actual, W, M, start, fromRound: start };
  }

  function fastRidge(drawArr, t) {
    const trainLen = Math.min(50, t - 35);
    if (trainLen < 15) {
      const out = new Float64Array(45);
      for (let k = Math.max(0, t - 20); k < t; k++) for (const v of drawArr[k]) out[v - 1]++;
      return normalize(out);
    }
    const XtX = Array.from({ length: 6 }, () => new Float64Array(6));
    const Xty = new Float64Array(6);
    const fsum = (k, len, n) => { let s = 0; for (let u = k - len; u < k; u++) if (drawArr[u].indexOf(n) >= 0) s++; return s / len; };
    for (let k = t - trainLen; k < t; k++) {
      const prev = drawArr[k - 1];
      for (let n = 1; n <= 45; n++) {
        const x = [fsum(k, 5, n), fsum(k, 15, n), fsum(k, 30, n), prev.indexOf(n) >= 0 ? 1 : 0,
          (prev.indexOf(n - 1) >= 0 || prev.indexOf(n + 1) >= 0) ? 1 : 0, 1];
        const y = drawArr[k].indexOf(n) >= 0 ? 1 : 0;
        for (let a = 0; a < 6; a++) { Xty[a] += x[a] * y; for (let b = 0; b < 6; b++) XtX[a][b] += x[a] * x[b]; }
      }
    }
    for (let a = 0; a < 6; a++) XtX[a][a] += 12;
    const w = solve6(XtX, Xty);
    const prev = drawArr[t - 1];
    const out = new Float64Array(45);
    for (let n = 1; n <= 45; n++) {
      const x = [fsum(t, 5, n), fsum(t, 15, n), fsum(t, 30, n), prev.indexOf(n) >= 0 ? 1 : 0,
        (prev.indexOf(n - 1) >= 0 || prev.indexOf(n + 1) >= 0) ? 1 : 0, 1];
      let v = 0; for (let a = 0; a < 6; a++) v += x[a] * w[a];
      out[n - 1] = v;
    }
    return normalize(out);
  }

  function evaluateScoreMatrix(scoreMat, actual, W, topK) {
    let hit6 = 0, hit5 = 0, hit4 = 0, sumHits = 0;
    const recent = [];
    for (let t = 0; t < W; t++) {
      const off = t * 45;
      const idx = Array.from({ length: 45 }, (_, i) => i).sort((a, b) => scoreMat[off + b] - scoreMat[off + a]).slice(0, topK);
      let hits = 0;
      for (const i of idx) hits += actual[t][i];
      if (hits === 6) hit6++; else if (hits === 5) hit5++; else if (hits === 4) hit4++;
      sumHits += hits;
      recent.push(hits);
    }
    const avg = sumHits / W;
    const expected = 6 * topK / 45;
    return {
      hit6, hit5, hit6_5: hit6 + hit5, hit4plus: hit6 + hit5 + hit4,
      avg_hits: Math.round(avg * 1000) / 1000,
      expected_random: Math.round(expected * 1000) / 1000,
      lift: Math.round((avg / expected) * 1000) / 1000,
      recent_10_avg: Math.round((recent.slice(-Math.min(10, W)).reduce((a, b) => a + b, 0) / Math.min(10, W)) * 100) / 100,
      jackpot_score: Math.round((hit6 * 18 + hit5 * 4.5 + hit4 + (avg - expected) * W * 1.5) * 100) / 100,
    };
  }

  function randGamma(shape) {
    // Marsaglia-Tsang
    if (shape < 1) return randGamma(shape + 1) * Math.pow(Math.random(), 1 / shape);
    const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x, v;
      do { x = randn(); v = 1 + c * x; } while (v <= 0);
      v = v * v * v;
      const u = Math.random();
      if (u < 1 - 0.0331 * x * x * x * x) return d * v;
      if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  }
  function randn() {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function optimizeWeights(drawArr, bonusArr, windowSize, topK, objective) {
    const wf = computeWalkforward(drawArr, bonusArr, Math.max(110, drawArr.length - windowSize));
    const { tensor, actual, W, M } = wf;
    const methods = [];
    for (let m = 0; m < M; m++) {
      const sm = new Float64Array(W * 45);
      for (let t = 0; t < W; t++) sm.set(tensor.subarray(t * M * 45 + m * 45, t * M * 45 + m * 45 + 45), t * 45);
      const ev = evaluateScoreMatrix(sm, actual, W, topK);
      methods.push(Object.assign({ key: METHOD_KEYS[m], name: METHOD_NAMES[METHOD_KEYS[m]] }, ev));
    }
    const defW = new Float64Array(M);
    let ssum = 0;
    for (let i = 0; i < M; i++) { defW[i] = DEFAULT_WEIGHTS[METHOD_KEYS[i]]; ssum += defW[i]; }
    for (let i = 0; i < M; i++) defW[i] /= ssum;

    const combine = (w) => {
      const sm = new Float64Array(W * 45);
      for (let t = 0; t < W; t++) {
        const base = t * M * 45;
        for (let n = 0; n < 45; n++) {
          let v = 0;
          for (let m = 0; m < M; m++) v += w[m] * tensor[base + m * 45 + n];
          sm[t * 45 + n] = v;
        }
      }
      return sm;
    };
    const obj = (ev) => objective === 'avg' ? ev.avg_hits * 100 + ev.hit6_5 * 0.5
      : ev.hit6 * 25 + ev.hit5 * 5 + ev.hit4plus * 0.6 + ev.avg_hits * 8;

    let bestW = defW.slice();
    let bestPerf = evaluateScoreMatrix(combine(defW), actual, W, topK);
    let bestVal = obj(bestPerf);

    const cands = [];
    for (let m = 0; m < M; m++) { const w = new Float64Array(M); w[m] = 1; cands.push(w); }
    const order = methods.map((m, i) => i).sort((a, b) => obj(methods[b]) - obj(methods[a]));
    for (const n of [2, 3, 4, 5, 6]) {
      const w = new Float64Array(M);
      order.slice(0, n).forEach((mi, rank) => { w[mi] = n - rank; });
      let s = 0; for (let i = 0; i < M; i++) s += w[i];
      for (let i = 0; i < M; i++) w[i] /= s;
      cands.push(w);
    }
    const nDir = 260;
    for (let k = 0; k < nDir; k++) {
      const w = new Float64Array(M);
      let s = 0;
      for (let i = 0; i < M; i++) { w[i] = randGamma(0.55); s += w[i]; }
      for (let i = 0; i < M; i++) w[i] /= s;
      cands.push(w);
    }
    for (const w of cands) {
      const ev = evaluateScoreMatrix(combine(w), actual, W, topK);
      const v = obj(ev);
      if (v > bestVal) { bestVal = v; bestW = w.slice(); bestPerf = ev; }
    }
    for (let k = 0; k < 120; k++) {
      const w = new Float64Array(M);
      let s = 0;
      for (let i = 0; i < M; i++) { w[i] = Math.max(0, bestW[i] + randn() * 0.035); s += w[i]; }
      if (s <= 0) continue;
      for (let i = 0; i < M; i++) w[i] /= s;
      const ev = evaluateScoreMatrix(combine(w), actual, W, topK);
      const v = obj(ev);
      if (v > bestVal) { bestVal = v; bestW = w.slice(); bestPerf = ev; }
    }

    let scaled = Array.from(bestW, (v) => Math.round(v * 100));
    const mx = Math.max.apply(null, scaled);
    if (mx > 50) scaled = scaled.map((v) => Math.round(v * 50 / mx));
    const optimizedWeights = {};
    METHOD_KEYS.forEach((k, i) => { optimizedWeights[k] = scaled[i]; });

    methods.forEach((m) => { m.opt_weight = optimizedWeights[m.key]; });
    methods.sort((a, b) => (b.hit6 - a.hit6) || (b.hit6_5 - a.hit6_5) || (b.avg_hits - a.avg_hits));

    return {
      window: W, from_round: drawArr.length - W, to_round: drawArr.length - 1, top_k: topK, objective,
      methods, default_perf: bestPerfOf(combine(defW), actual, W, topK),
      optimized_perf: bestPerf, optimized_weights: optimizedWeights,
      _wf: wf,
    };
    function bestPerfOf(sm) { return evaluateScoreMatrix(sm, actual, W, topK); }
  }

  /* --------------------------------------------- 전략 비교 백테스트 (신규)
   * 회차 구간을 정하고, 여러 전략이 매 회차 5게임을 생성했을 때의 실제 성적을
   * 등수별 적중 횟수·ROI·최대 일치 개수 분포·회차별 내역으로 비교한다.
   * walkforward 텐서(t-1회차까지의 정보)만 사용하므로 미래 데이터 누수가 없다.
   */
  const HOTCOLD_WEIGHTS = {
    freq_all: 12, recent_hot: 14, recent_cold: 8, gap_overdue: 14,
    carry_neighbor: 8, ema_momentum: 8, markov: 10, cooccurrence: 8,
    bayesian: 8, ml: 9, nakcheom_zone: 5, regression_cycle: 5,
    nine_palace: 4, ending_digit_flow: 4, three_split: 3, bonus_link: 3,
  };

  const BACKTEST_STRATEGIES = [
    { key: 'ensemble', name: '기존 가중치 스나이퍼', weightKind: 'default', temp: 0.70, div: 35, pool: 150 },
    { key: 'hotcold', name: '핫·콜드 균형', weightKind: 'hotcold', temp: 0.80, div: 32, pool: 150 },
    { key: 'wheel', name: '5게임 분산 휠링', weightKind: 'default', temp: 0.95, div: 90, pool: 200 },
    { key: 'random', name: '완전 랜덤 대조군', uniform: true, div: 0, pool: 5 },
  ];

  const PRIZES = { 1: 2000000000, 2: 55000000, 3: 1500000, 4: 50000, 5: 5000 };

  function rankOf(match, bonusHit) {
    if (match === 6) return 1;
    if (match === 5 && bonusHit) return 2;
    if (match === 5) return 3;
    if (match === 4) return 4;
    if (match === 3) return 5;
    return 0;
  }

  function createBacktest(drawArr, bonusArr, opts) {
    const o = opts || {};
    const n = drawArr.length;
    const total = Math.max(111, Math.min(o.fromRound || n - 100, n)); // 1-based 시작 회차
    const startIdx = total - 1;
    const wf = computeWalkforward(drawArr, bonusArr, startIdx);
    const { tensor, W, M } = wf;
    const numGames = Math.max(1, Math.min(10, o.numGames || 5));
    const filters = Object.assign({}, DEFAULT_FILTERS, o.filters || {}, { exclude_hist_5plus: false });
    const keys = (o.strategies && o.strategies.length) ? o.strategies : BACKTEST_STRATEGIES.map((s) => s.key);
    const poolCap = o.light ? 60 : 999;
    const strategies = BACKTEST_STRATEGIES.filter((s) => keys.indexOf(s.key) >= 0);

    const state = strategies.map(() => ({
      ranks: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      bestMatchDist: [0, 0, 0, 0, 0, 0, 0],
      prize: 0, cost: 0, rows: [], gamesTested: 0,
    }));
    let cursor = 0;

    function probsFor(strategy, step) {
      const w = strategy.weightKind === 'hotcold' ? HOTCOLD_WEIGHTS : DEFAULT_WEIGHTS;
      let wsum = 0;
      for (const k of METHOD_KEYS) wsum += (w[k] || 0);
      const combined = new Float64Array(45);
      for (let nn = 0; nn < 45; nn++) {
        let v = 0;
        for (let m = 0; m < M; m++) v += ((w[METHOD_KEYS[m]] || 0) / wsum) * tensor[step * M * 45 + m * 45 + nn];
        combined[nn] = v;
      }
      const probs = new Float64Array(45);
      if (strategy.uniform) { probs.fill(1 / 45); return { combined, probs }; }
      const mv = mean(combined);
      let sd = 0; for (let i = 0; i < 45; i++) sd += (combined[i] - mv) ** 2;
      sd = Math.sqrt(sd / 45);
      let pt = 0;
      for (let i = 0; i < 45; i++) {
        const z = (combined[i] - mv) / (Math.max(sd, 1) / strategy.temp);
        probs[i] = Math.exp(Math.max(-4, Math.min(4, z)));
        pt += probs[i];
      }
      for (let i = 0; i < 45; i++) probs[i] /= pt;
      return { combined, probs };
    }

    function step() {
      if (cursor >= W) return { done: true, progress: 1 };
      const t = startIdx + cursor;
      const actual = new Set(drawArr[t]);
      const bonus = bonusArr[t];
      const prize1 = drawArr[t].prize && drawArr[t].prize > 0 ? drawArr[t].prize : PRIZES[1];
      const available = Array.from({ length: 45 }, (_, i) => i + 1);

      strategies.forEach((strategy, si) => {
        const st = state[si];
        const { combined, probs } = probsFor(strategy, cursor);
        let games = [];
        if (strategy.uniform) {
          for (let g = 0; g < numGames; g++) {
            const pool = available.slice(); const pick = [];
            for (let k = 0; k < 6; k++) { const j = Math.floor(Math.random() * pool.length); pick.push(pool[j]); pool.splice(j, 1); }
            games.push(pick.sort((a, b) => a - b));
          }
        } else {
          const candidates = [];
          let attempts = 0;
          const poolSize = Math.min(strategy.pool, poolCap);
          while (candidates.length < poolSize && attempts < poolSize * 12) {
            attempts++;
            const pick = weightedSample(available, probs, 6, []).sort((a, b) => a - b);
            if (passesFilters(pick, filters, null)) candidates.push([pick, comboFitness(pick, combined, null, strategy.key)]);
          }
          if (candidates.length < numGames) {
            while (candidates.length < numGames) {
              const pick = weightedSample(available, probs, 6, []).sort((a, b) => a - b);
              candidates.push([pick, 0]);
            }
          }
          games = selectOrthogonal(candidates, numGames, 0, strategy.div);
        }
        let best = 0, bestGames = [], prizeSum = 0;
        for (const g of games) {
          let mm = 0;
          for (const v of g) if (actual.has(v)) mm++;
          const bonusHit = g.indexOf(bonus) >= 0;
          const rank = rankOf(mm, bonusHit);
          if (rank) {
            st.ranks[rank]++;
            prizeSum += rank === 1 ? prize1 : PRIZES[rank];
          }
          if (mm > best) { best = mm; bestGames = [g]; }
          else if (mm === best) bestGames.push(g);
          st.gamesTested++;
        }
        st.bestMatchDist[best]++;
        st.prize += prizeSum;
        st.cost += games.length * 1000;
        st.rows.push({
          round: drawArr[t].round, date: drawArr[t].date, bestMatch: best,
          rank: best === 6 ? 1 : (best === 5 ? (bestGames.some((g) => g.indexOf(bonus) >= 0) ? 2 : 3) : (best === 4 ? 4 : (best === 3 ? 5 : 0))),
          prize: prizeSum, games: bestGames.slice(0, 1), winning: drawArr[t].numbers, bonus,
        });
      });
      cursor++;
      return { done: cursor >= W, progress: cursor / W, round: drawArr[t].round };
    }

    function result() {
      return {
        fromRound: drawArr[startIdx].round, toRound: drawArr[n - 1].round, rounds: W, numGames,
        strategies: strategies.map((s, i) => {
          const st = state[i];
          return {
            key: s.key, name: s.name,
            ranks: st.ranks,
            hit3plus: st.rows.filter((r) => r.bestMatch >= 3).length,
            hit4plus: st.rows.filter((r) => r.bestMatch >= 4).length,
            hit5plus: st.rows.filter((r) => r.bestMatch >= 5).length,
            bestMatchDist: st.bestMatchDist,
            prize: st.prize, cost: st.cost,
            roi: st.cost ? Math.round((st.prize / st.cost * 100) * 10) / 10 : 0,
            rows: st.rows,
            gamesTested: st.gamesTested,
          };
        }),
      };
    }

    return { step, result, totalRounds: W, fromRound: drawArr[startIdx].round, toRound: drawArr[n - 1].round };
  }

  /* ------------------------------------------------------- 역대 1등 분포 프로필 */
  function historicalProfile(draws) {
    const sums = [], acs = [], odds = [], lows = [], consec = [], empty = [], endMax = [], popIdx = [];
    for (const d of draws) {
      const ev = evaluateCombo(d.numbers, null);
      sums.push(ev.sum); acs.push(ev.ac); odds.push(ev.odd); lows.push(ev.low);
      consec.push(ev.consec_pairs); empty.push(ev.empty_zones); endMax.push(ev.same_ending_max);
      popIdx.push(ev.popularity_index);
    }
    const pct = (arr, p) => {
      const a = arr.slice().sort((x, y) => x - y);
      const i = Math.min(a.length - 1, Math.max(0, Math.round((p / 100) * (a.length - 1))));
      return a[i];
    };
    return {
      sum_p05: pct(sums, 5), sum_p50: pct(sums, 50), sum_p95: pct(sums, 95),
      ac_p05: pct(acs, 5), ac_p50: pct(acs, 50),
      odd_min: Math.min.apply(null, odds), odd_max: Math.max.apply(null, odds),
      low_min: Math.min.apply(null, lows), low_max: Math.max.apply(null, lows),
      consec_p95: pct(consec, 95), empty_p95: pct(empty, 95), endmax_p95: pct(endMax, 95),
      pop_p05: pct(popIdx, 5), pop_p50: pct(popIdx, 50), pop_p95: pct(popIdx, 95),
      count: draws.length,
    };
  }

  /** 역대 1등 90% 구간 필터 프리셋 */
  function historyFilters(draws) {
    const p = historicalProfile(draws);
    return {
      preset: 'history90',
      sum_min: p.sum_p05, sum_max: p.sum_p95, ac_min: Math.max(1, p.ac_p05),
      exclude_extreme_oe: true, exclude_extreme_lh: true,
      max_consec_pairs: Math.max(1, p.consec_p95), max_same_ending: Math.max(3, p.endmax_p95),
      max_empty_zones: Math.max(2, p.empty_p95), exclude_split3_empty: false,
      max_same_palace: 4, exclude_hist_5plus: false,
    };
  }

  /** 1등 확률 100% 보존(필터 없음) 프리셋 */
  function openFilters() {
    return {
      preset: 'open',
      sum_min: 21, sum_max: 255, ac_min: 0,
      exclude_extreme_oe: false, exclude_extreme_lh: false,
      max_consec_pairs: 5, max_same_ending: 6, max_empty_zones: 4,
      exclude_split3_empty: false, max_same_palace: 6, exclude_hist_5plus: false,
    };
  }

  const api = {
    TOTAL_COMBOS, METHOD_KEYS, METHOD_NAMES, DEFAULT_WEIGHTS, DEFAULT_FILTERS,
    analyze, evaluateCombo, acValue, popularityIndex, contrarianScore,
    generateGames, passesFilters, runFilterBacktest, checkCombo,
    portfolioOdds, portfolioStructure, firstPrizeOdds,
    computeWalkforward, optimizeWeights, createBacktest, BACKTEST_STRATEGIES, PRIZES,
    historicalProfile, historyFilters, openFilters,
    chi2PValue,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.LottoEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
