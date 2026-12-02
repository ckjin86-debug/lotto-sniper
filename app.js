/* ============================================================================
 * LOTTO 1ST SNIPER — UI 컨트롤러 (정적, 서버 없음)
 * ==========================================================================*/
(function () {
  'use strict';
  const E = window.LottoEngine;
  const $ = (id) => document.getElementById(id);
  const TICKET_KEY = 'lotto_sniper_tickets_v1';

  /* ------------------------------------------------------------ data */
  const draws = window.LOTTO_DRAWS.map((r, i) => ({
    round: i + 1, date: r[0], numbers: r.slice(1, 7), bonus: r[7], winners: r[8], prize: r[9],
  }));
  const drawArr = draws.map((d) => d.numbers);
  const bonusArr = draws.map((d) => d.bonus);
  const drawByRound = new Map(draws.map((d) => [d.round, d]));
  const latest = draws[draws.length - 1];
  let A = null;

  const STRATEGIES = [
    { key: 'orthogonal_ensemble', name: '🎯 직교 커버링 앙상블', desc: '16대 분석법 앙상블 + 1등 구조 필터 + 5게임 중복 최소화', badge: '추천', cls: 'badge-green' },
    { key: 'anchor_sniper', name: '🔫 축수 집중 저격 (휠링)', desc: '최상위 축수 2개(또는 지정 고정수)를 5게임에 고정 배치', badge: '고정수', cls: 'badge-gold' },
    { key: 'contrarian_jackpot', name: '💎 비인기 1등 모드', desc: '생일(1~31)·인기 패턴을 피해 당첨 시 동수 수령인을 줄이는 조합', badge: '선택', cls: '' },
    { key: 'genetic_evolution', name: '🧬 유전 알고리즘 진화', desc: '수백 조합을 10세대 교차·돌연변이로 진화시켜 상위 5게임 추출', badge: 'AI', cls: '' },
    { key: 'delta_system', name: '🌐 델타 로또 시스템', desc: '번호 간 간격(Delta) 분포를 역대 1등 황금 간격에 맞춤', badge: '해외', cls: '' },
    { key: 'pure_filtered_random', name: '🎲 순수 확률 + 필터 직교', desc: '번호 편향 없이 균등 확률로 뽑고 극단 조합만 제거', badge: '편향 배제', cls: '' },
    { key: 'coverage_wheel', name: '🎡 5게임 완전 분산 휠링', desc: '5게임 간 겹침을 최소화해 최대 30개 번호 영역을 커버', badge: 'NEW', cls: 'badge-gold' },
  ];

  const WEIGHTS = [
    ['freq_all', '전체 출현빈도'], ['recent_hot', '최근 핫넘버'], ['recent_cold', '최근 콜드(역발상)'],
    ['gap_overdue', '미출현 회귀압력'], ['carry_neighbor', '이월수·이웃수'], ['ema_momentum', 'EMA 모멘텀'],
    ['markov', '마르코프 전이'], ['cooccurrence', '궁합수(PMI)'], ['bayesian', '베이지안 사후'],
    ['ml', 'ML(Ridge) 예측'], ['nakcheom_zone', '낙첨표 위험률'], ['regression_cycle', '다중 회귀수'],
    ['nine_palace', '9궁도'], ['ending_digit_flow', '끝수 흐름'], ['three_split', '3분할 회귀'], ['bonus_link', '보너스 연계'],
  ];

  let selectedStrategy = 'orthogonal_ensemble';
  let pickMode = 'fixed';
  const fixedSet = new Set();
  const excludedSet = new Set();
  let lastGenerated = null;
  let lastOptimized = null;
  let currentSort = { key: 'ensemble', desc: true };
  let historyOffset = 0;
  let currentFilters = Object.assign({}, E.DEFAULT_FILTERS);

  /* ------------------------------------------------------------ utils */
  const fmtKrw = (v) => {
    if (!v) return '0원';
    if (v >= 100000000) return (v / 100000000).toFixed(2) + '억원';
    if (v >= 10000) {
      const man = v / 10000;
      return (Number.isInteger(man) ? man.toLocaleString() : man.toFixed(1)) + '만원';
    }
    return v.toLocaleString() + '원';
  };
  const pad2 = (n) => String(n).padStart(2, '0');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function toast(msg, ms) {
    const el = $('toast'); el.textContent = msg; el.classList.add('show');
    clearTimeout(window._tt); window._tt = setTimeout(() => el.classList.remove('show'), ms || 2400);
  }
  function ballClass(n) { return n <= 10 ? 'ball-y' : n <= 20 ? 'ball-b' : n <= 30 ? 'ball-r' : n <= 40 ? 'ball-g' : 'ball-gr'; }
  function ball(n, cls) { return `<span class="ball ${ballClass(n)} ${cls || ''}">${n}</span>`; }
  function balls(list, cls) { return list.map((n) => ball(n, cls)).join(''); }

  /* ------------------------------------------------------------ copy */
  async function copyText(text, label) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        toast((label || '번호') + ' 복사 완료');
        return;
      }
      throw new Error('no clipboard');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
      document.body.removeChild(ta);
      if (ok) toast((label || '번호') + ' 복사 완료');
      else showModal(label || '번호', text);
    }
  }
  function showModal(title, text) {
    $('modalTitle').textContent = title;
    $('modalText').value = text;
    $('modal').classList.remove('hide');
  }

  /* ------------------------------------------------------------ charts */
  const tips = {};
  function ensureTip() {
    let t = document.querySelector('.chart-tip');
    if (!t) { t = document.createElement('div'); t.className = 'chart-tip'; document.body.appendChild(t); }
    return t;
  }
  function drawBars(canvas, opt) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const labels = opt.labels, values = opt.values;
    const n = values.length;
    const padL = opt.padL || 30, padR = 8, padT = 12;
    const padB = opt.padB || (opt.rotate ? 34 : 22);
    const W = rect.width - padL - padR, H = rect.height - padT - padB;
    const maxV = opt.max || Math.max.apply(null, values) * 1.08 || 1;
    const minV = opt.min || 0;

    // grid
    ctx.strokeStyle = 'rgba(255,255,255,.07)';
    ctx.fillStyle = '#8d9dbb';
    ctx.font = '9px system-ui,sans-serif';
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    const rows = 4;
    for (let i = 0; i <= rows; i++) {
      const val = minV + (maxV - minV) * i / rows;
      const y = padT + H - (H * i / rows);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + W, y); ctx.stroke();
      ctx.fillText(String(Math.round(val)), padL - 4, y);
    }

    const slot = W / n;
    const bw = Math.max(2, slot * (opt.barRatio || 0.68));
    const bars = [];
    for (let i = 0; i < n; i++) {
      const v = Math.max(minV, Math.min(maxV, values[i]));
      const h = (v - minV) / (maxV - minV) * H;
      const x = padL + slot * i + (slot - bw) / 2;
      const y = padT + H - h;
      const color = opt.colorAt ? opt.colorAt(i, values[i]) : 'rgba(245,178,26,.8)';
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, color); g.addColorStop(1, color.replace(/[\d.]+\)$/, '0.35)'));
      ctx.fillStyle = g;
      const r = Math.min(3, bw / 2);
      ctx.beginPath();
      ctx.moveTo(x, padT + H);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.lineTo(x + bw - r, y);
      ctx.quadraticCurveTo(x + bw, y, x + bw, y + r);
      ctx.lineTo(x + bw, padT + H);
      ctx.closePath();
      ctx.fill();
      bars.push({ x0: padL + slot * i, x1: padL + slot * (i + 1), value: values[i], label: labels[i] });
    }

    // axis labels
    ctx.fillStyle = '#8d9dbb';
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const every = opt.xEvery || Math.ceil(n / 12);
    for (let i = 0; i < n; i++) {
      if (i % every !== 0 && i !== n - 1) continue;
      const x = padL + slot * i + slot / 2;
      let txt = labels[i];
      if (opt.rotate) {
        ctx.save(); ctx.translate(x, padT + H + 6); ctx.rotate(-Math.PI / 3.6);
        ctx.textAlign = 'right'; ctx.fillText(txt, 0, 0); ctx.restore();
      } else {
        ctx.fillText(txt.length > 6 ? txt.slice(0, 6) : txt, x, padT + H + 5);
      }
    }

    // line overlay
    if (opt.lineValues) {
      ctx.strokeStyle = opt.lineColor || '#f59e0b';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const v = Math.max(minV, Math.min(maxV, opt.lineValues[i]));
        const x = padL + slot * i + slot / 2;
        const y = padT + H - (v - minV) / (maxV - minV) * H;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    canvas._bars = bars;
    canvas._padL = padL; canvas._padT = padT; canvas._H = H;
    if (!canvas._tipBound) {
      canvas._tipBound = true;
      const tip = ensureTip();
      const move = (ev) => {
        const bars2 = canvas._bars || [];
        if (!bars2.length) return;
        const r2 = canvas.getBoundingClientRect();
        const px = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r2.left;
        const b = bars2.find((x) => px >= x.x0 && px < x.x1);
        if (!b) { tip.style.opacity = 0; return; }
        const fmt = canvas._fmt || ((v) => v);
        tip.textContent = `${b.label} · ${fmt(b.value)}`;
        tip.style.left = Math.min(window.innerWidth - 120, (ev.touches ? ev.touches[0].clientX : ev.clientX) + 10) + 'px';
        tip.style.top = ((ev.touches ? ev.touches[0].clientY : ev.clientY) - 34) + 'px';
        tip.style.opacity = 1;
      };
      canvas.addEventListener('mousemove', move);
      canvas.addEventListener('touchstart', move, { passive: true });
      canvas.addEventListener('touchmove', move, { passive: true });
      canvas.addEventListener('mouseleave', () => { tip.style.opacity = 0; });
      canvas.addEventListener('touchend', () => { setTimeout(() => { tip.style.opacity = 0; }, 1200); });
    }
  }

  const decadeColor = (i) => {
    const n = i + 1;
    if (n <= 10) return 'rgba(245,178,26,.92)';
    if (n <= 20) return 'rgba(59,130,246,.92)';
    if (n <= 30) return 'rgba(239,68,68,.92)';
    if (n <= 40) return 'rgba(148,163,184,.92)';
    return 'rgba(34,197,94,.92)';
  };

  /* ------------------------------------------------------------ boot */
  function boot() {
    const msg = $('splashMsg');
    setTimeout(() => {
      try {
        A = E.analyze(draws);
      } catch (e) {
        msg.textContent = '분석 오류: ' + e.message;
        return;
      }
      $('splash').classList.add('hide');
      $('loadChip').textContent = '● 즉시 로드';
      $('brandSub').textContent = `${A.summary.latest_round}회 · ${draws.length.toLocaleString()}회 데이터 내장`;
      renderHeader();
      renderHero();
      renderStrategies();
      renderPicker();
      renderWeights();
      applyFilters(E.DEFAULT_FILTERS);
      renderKpis();
      renderMetricSelect();
      loadTickets();
      renderHistory(0);
      bindAll();
      renderBtStrategyChips();
    }, 60);
  }

  function renderHeader() {
    const s = A.summary;
    $('latestBanner').innerHTML =
      `<span><b>${s.latest_round}회</b> ${s.latest_date}</span>` +
      `<span class="balls">${balls(s.latest_numbers, 'ball-sm')}<span style="color:#8d9dbb;padding:0 2px">+</span>${ball(s.latest_bonus, 'ball-sm')}</span>`;
  }

  function nextRoundDate() {
    const d = new Date(latest.date + 'T20:45:00+09:00');
    d.setDate(d.getDate() + 7);
    return d;
  }
  function renderHero() {
    const nextRound = latest.round + 1;
    $('heroRound').textContent = `제 ${nextRound}회`;
    const target = nextRoundDate();
    const update = () => {
      const diff = target - new Date();
      if (diff <= 0) { $('heroCountdown').textContent = '추첨 완료 · 결과 대기'; return; }
      const d = Math.floor(diff / 86400000), h = Math.floor((diff % 86400000) / 3600000), m = Math.floor((diff % 3600000) / 60000);
      $('heroCountdown').textContent = `추첨까지 ${d}일 ${h}시간 ${m}분 · ${target.getMonth() + 1}/${target.getDate()} 20:45`;
    };
    update(); setInterval(update, 30000);
    $('heroBalls').innerHTML = balls(latest.numbers, 'ball-sm');
    $('heroGames').textContent = '5';
    $('heroCost').textContent = '5,000원';
    $('heroOdds').textContent = '1/' + E.firstPrizeOdds(5).oneIn.toLocaleString();
  }

  function renderStrategies() {
    $('strategyList').innerHTML = STRATEGIES.map((s) => `
      <div class="strategy-item ${s.key === selectedStrategy ? 'active' : ''}" data-strategy="${s.key}">
        <div class="st-name"><span>${s.name}</span><span class="badge ${s.cls}">${s.badge}</span></div>
        <div class="st-desc">${s.desc}</div>
      </div>`).join('');
    $('strategyList').querySelectorAll('.strategy-item').forEach((el) => {
      el.addEventListener('click', () => {
        selectedStrategy = el.dataset.strategy;
        $('strategyList').querySelectorAll('.strategy-item').forEach((e) => e.classList.toggle('active', e === el));
      });
    });
  }

  function renderPicker() {
    const grid = $('pickerGrid');
    grid.innerHTML = '';
    for (let n = 1; n <= 45; n++) {
      const cell = document.createElement('div');
      cell.className = 'pick-cell'; cell.textContent = n; cell.dataset.num = n;
      cell.addEventListener('click', () => {
        if (pickMode === 'fixed') toggleFixed(n); else toggleExcluded(n);
      });
      cell.addEventListener('contextmenu', (e) => { e.preventDefault(); toggleExcluded(n); });
      grid.appendChild(cell);
    }
  }
  function toggleFixed(n) {
    if (fixedSet.has(n)) fixedSet.delete(n);
    else { if (fixedSet.size >= 5) { toast('고정수는 최대 5개'); return; } excludedSet.delete(n); fixedSet.add(n); }
    paintPicker();
  }
  function toggleExcluded(n) {
    if (excludedSet.has(n)) excludedSet.delete(n);
    else { fixedSet.delete(n); excludedSet.add(n); }
    paintPicker();
  }
  function paintPicker() {
    $('pickerGrid').querySelectorAll('.pick-cell').forEach((c) => {
      const n = +c.dataset.num;
      c.classList.toggle('fixed', fixedSet.has(n));
      c.classList.toggle('excluded', excludedSet.has(n));
    });
    const f = Array.from(fixedSet).sort((a, b) => a - b);
    const x = Array.from(excludedSet).sort((a, b) => a - b);
    $('pickedSummary').innerHTML = `고정수 <b style="color:#34d399">${f.length ? f.join(', ') : '없음'}</b> · 제외수 <b style="color:#f87171">${x.length ? x.join(', ') : '없음'}</b>`;
  }

  function renderWeights() {
    $('weightSliders').innerHTML = WEIGHTS.map(([k, label]) => `
      <div class="wrow"><span>${label}</span>
        <input type="range" id="w_${k}" min="0" max="50" value="${E.DEFAULT_WEIGHTS[k]}">
        <b id="wv_${k}">${E.DEFAULT_WEIGHTS[k]}</b></div>`).join('');
    WEIGHTS.forEach(([k]) => {
      const el = $(`w_${k}`);
      el.addEventListener('input', () => { $(`wv_${k}`).textContent = el.value; });
    });
  }
  function applyWeights(w) {
    WEIGHTS.forEach(([k]) => {
      const v = w[k] != null ? w[k] : 0;
      if ($(`w_${k}`)) { $(`w_${k}`).value = v; $(`wv_${k}`).textContent = v; }
    });
  }
  function currentWeights() {
    const o = {};
    WEIGHTS.forEach(([k]) => { o[k] = parseFloat($(`w_${k}`).value || '0'); });
    return o;
  }

  function applyFilters(f) {
    currentFilters = Object.assign({}, E.DEFAULT_FILTERS, f);
    $('f_sum_min').value = currentFilters.sum_min;
    $('f_sum_max').value = currentFilters.sum_max;
    $('f_ac_min').value = currentFilters.ac_min;
    $('f_max_consec').value = currentFilters.max_consec_pairs;
    $('f_max_ending').value = currentFilters.max_same_ending;
    $('f_max_empty').value = currentFilters.max_empty_zones;
    $('f_extreme_oe').checked = !!currentFilters.exclude_extreme_oe;
    $('f_extreme_lh').checked = !!currentFilters.exclude_extreme_lh;
    $('f_split3_empty').checked = !!currentFilters.exclude_split3_empty;
    $('f_hist_5plus').checked = !!currentFilters.exclude_hist_5plus;
    document.querySelectorAll('#filterPresets .chip-btn').forEach((b) => b.classList.toggle('active', b.dataset.preset === currentFilters.preset));
    const h = $('filterHint');
    if (h) {
      h.textContent = currentFilters.preset === 'open'
        ? '필터를 거의 걸지 않습니다. 8,145,060개 조합 전체가 후보입니다.'
        : currentFilters.preset === 'history90'
          ? `역대 1등의 5~95% 구간: 합계 ${currentFilters.sum_min}~${currentFilters.sum_max} · AC≥${currentFilters.ac_min}`
          : `합계 ${currentFilters.sum_min}~${currentFilters.sum_max} · AC≥${currentFilters.ac_min} · 연번≤${currentFilters.max_consec_pairs}쌍 · 동일끝수≤${currentFilters.max_same_ending}`;
    }
  }
  function readFilterInputs() {
    return {
      preset: 'custom',
      sum_min: +$('f_sum_min').value, sum_max: +$('f_sum_max').value, ac_min: +$('f_ac_min').value,
      max_consec_pairs: +$('f_max_consec').value, max_same_ending: +$('f_max_ending').value,
      max_empty_zones: +$('f_max_empty').value,
      exclude_extreme_oe: $('f_extreme_oe').checked, exclude_extreme_lh: $('f_extreme_lh').checked,
      exclude_split3_empty: $('f_split3_empty').checked, exclude_hist_5plus: $('f_hist_5plus').checked,
      max_same_palace: 3,
    };
  }

  /* ------------------------------------------------------------ generate */
  async function generate() {
    const btn = $('btnGenerate');
    btn.disabled = true; btn.textContent = '⏳ 계산 중…';
    await sleep(20);
    try {
      const numGames = Math.max(1, Math.min(20, parseInt($('genNumGames').value || '5', 10)));
      const t0 = performance.now();
      const res = E.generateGames({
        analysis: A, draws, strategy: selectedStrategy, numGames,
        weights: currentWeights(), filters: readFilterInputs(),
        fixed: Array.from(fixedSet), excluded: Array.from(excludedSet),
      });
      const ms = Math.round(performance.now() - t0);
      lastGenerated = res;
      renderGenerated(res, ms);
      $('btnSaveTicket').disabled = false;
      $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      toast('오류: ' + e.message, 3500);
    } finally {
      btn.disabled = false; btn.textContent = '🚀 5게임 생성';
    }
  }

  function renderGenerated(data, ms) {
    const p = data.portfolio;
    const strat = STRATEGIES.find((s) => s.key === data.strategy);
    const warn = p.relaxed_warning ? '<span class="badge badge-red">필터 완화됨</span>' : '<span class="badge badge-green">필터 통과</span>';
    $('portfolioSummary').className = '';
    $('portfolioSummary').innerHTML = `
      <div class="sum-chips">
        <span class="badge badge-gold">제 ${latest.round + 1}회</span>
        <span class="badge">${strat ? strat.name : data.strategy}</span>
        <span class="badge">${p.game_count}게임 · ${p.cost_krw.toLocaleString()}원</span>
        <span class="badge">번호 커버 ${p.unique_numbers_covered}/45</span>
        <span class="badge ${p.unique_combos === p.game_count ? 'badge-green' : 'badge-red'}">고유 조합 ${p.unique_combos}/${p.game_count}</span>
        ${p.auto_anchors.length ? `<span class="badge badge-gold">자동 축수 ${p.auto_anchors.join(', ')}</span>` : ''}
        ${warn}
        <span class="badge">${ms}ms</span>
      </div>`;

    const letters = 'ABCDEFGHIJKLMNOPQRST';
    $('generatedGamesList').innerHTML = data.games.map((g, i) => `
      <div class="game-card">
        <div class="game-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="game-let">${letters[i] || i + 1}</span>
            <div class="game-balls">${balls(g.numbers, 'ball-lg')}</div>
          </div>
          <div class="row-gap">
            <span class="badge badge-gold">적합도 ${g.fitness}</span>
            <button class="btn btn-sm" data-copy-game="${i}">복사</button>
          </div>
        </div>
        <div class="game-metrics">
          <span class="pill">합계 <b>${g.sum}</b></span>
          <span class="pill">AC <b>${g.ac}</b></span>
          <span class="pill">홀짝 <b>${g.odd_even}</b></span>
          <span class="pill">고저 <b>${g.low_high}</b></span>
          <span class="pill">3분할 <b>${g.split3_str}</b></span>
          <span class="pill">델타 <b>${g.delta_score}</b></span>
          <span class="pill">낙첨합 <b>${g.nakcheom_sum}</b></span>
          <span class="pill">연번 <b>${g.consec_pairs}쌍</b></span>
          <span class="pill">소수 <b>${g.prime_count}</b></span>
          <span class="pill">궁합 <b>${g.synergy_pmi >= 0 ? '+' : ''}${g.synergy_pmi}</b></span>
          <span class="pill">독식지수 <b>${g.contrarian_score}</b></span>
          <span class="pill">인기도 <b>${g.popularity_index}</b></span>
          <span class="pill">역대최대일치 <b>${g.max_hist_match}개</b></span>
        </div>
      </div>`).join('');

    $('generatedGamesList').querySelectorAll('[data-copy-game]').forEach((b) => {
      b.addEventListener('click', () => {
        const g = data.games[+b.dataset.copyGame];
        copyText(g.numbers.map(pad2).join(' '), `게임 ${letters[+b.dataset.copyGame]} 번호`);
      });
    });

    // 포트폴리오 확률 (몬테카를로)
    const games = data.games.map((g) => g.numbers);
    const odds = E.portfolioOdds(games, 60000);
    const st = E.portfolioStructure(games);
    const first = E.firstPrizeOdds(games.length);
    $('oddsPanel').innerHTML = `
      <div class="odds-grid">
        <div class="odds-box"><span>1등 확률 (${first.games}게임)</span><b>1/${first.oneIn.toLocaleString()}</b></div>
        <div class="odds-box"><span>한 게임이라도 3개+</span><b>${(odds.p3plus * 100).toFixed(2)}%</b></div>
        <div class="odds-box"><span>4개+ 적중 확률</span><b>${(odds.p4plus * 100).toFixed(3)}%</b></div>
        <div class="odds-box"><span>5개+ 적중 확률</span><b>${(odds.p5plus * 100).toFixed(4)}%</b></div>
      </div>
      <div class="hint">평균 겹침 ${st.avg_overlap}개 · 최대 겹침 ${st.max_overlap}개 · 중복 조합 ${st.duplicate_waste}개.
      1등 확률은 조합 내용과 무관하게 게임 수로만 결정되며, 위 3/4/5개 확률은 6만 회 몬테카를로 추정치입니다.</div>`;
  }

  async function copyAll() {
    if (!lastGenerated) { toast('먼저 번호를 생성하세요'); return; }
    const letters = 'ABCDEFG';
    const text = `[제 ${latest.round + 1}회 · 로또 1등 스나이퍼]\n` + lastGenerated.games
      .map((g, i) => `${letters[i]}: ${g.numbers.map(pad2).join(' ')}`).join('\n');
    await copyText(text, '전체 번호');
  }

  async function shareGames() {
    if (!lastGenerated) { toast('먼저 번호를 생성하세요'); return; }
    const letters = 'ABCDEFG';
    const text = `[제 ${latest.round + 1}회]\n` + lastGenerated.games
      .map((g, i) => `${letters[i]}: ${g.numbers.map(pad2).join(' ')}`).join('\n');
    if (navigator.share) {
      try { await navigator.share({ title: '로또 1등 스나이퍼', text }); return; } catch (_) { /* cancel */ }
    }
    copyText(text, '전체 번호');
  }

  /* ------------------------------------------------------------ tickets */
  function getTickets() {
    try { return JSON.parse(localStorage.getItem(TICKET_KEY) || '[]'); } catch (_) { return []; }
  }
  function setTickets(list) { localStorage.setItem(TICKET_KEY, JSON.stringify(list)); }

  function saveTicket() {
    if (!lastGenerated) return;
    const round = latest.round + 1;
    const memo = prompt(`제 ${round}회 구매 메모 (선택)`, '') || '';
    const list = getTickets();
    list.unshift({
      id: Date.now(), round, strategy: (STRATEGIES.find((s) => s.key === lastGenerated.strategy) || {}).name || lastGenerated.strategy,
      games: lastGenerated.games.map((g) => g.numbers), memo, createdAt: new Date().toLocaleString('ko-KR'),
    });
    setTickets(list);
    toast('구매 기록이 저장되었습니다');
    loadTickets();
  }

  function scoreGame(nums, d) {
    let m = 0;
    for (const n of nums) if (d.numbers.indexOf(n) >= 0) m++;
    const bonus = nums.indexOf(d.bonus) >= 0;
    let rank = 0;
    if (m === 6) rank = 1; else if (m === 5 && bonus) rank = 2; else if (m === 5) rank = 3;
    else if (m === 4) rank = 4; else if (m === 3) rank = 5;
    return { m, bonus, rank };
  }

  function loadTickets() {
    const list = getTickets();
    let cost = 0, prize = 0, bestRank = 0, drawn = 0;
    const PRIZE = { 1: 0, 2: 55000000, 3: 1500000, 4: 50000, 5: 5000 };
    list.forEach((t) => {
      cost += t.games.length * 1000;
      const d = drawByRound.get(t.round);
      if (d) {
        drawn++;
        t.games.forEach((g) => {
          const r = scoreGame(g, d);
          if (r.rank) {
            prize += r.rank === 1 ? (d.prize || 2000000000) : PRIZE[r.rank];
            if (!bestRank || r.rank < bestRank) bestRank = r.rank;
          }
        });
      }
    });
    $('ticketKpis').innerHTML = `
      <div class="kpi"><div class="kpi-label">저장된 세트</div><div class="kpi-val">${list.length}</div><div class="kpi-sub">채점 완료 ${drawn}</div></div>
      <div class="kpi"><div class="kpi-label">누적 투자</div><div class="kpi-val">${cost.toLocaleString()}원</div></div>
      <div class="kpi"><div class="kpi-label">누적 당첨금</div><div class="kpi-val" style="color:#34d399">${fmtKrw(prize)}</div></div>
      <div class="kpi"><div class="kpi-label">최고 성적</div><div class="kpi-val" style="color:#fbbf24">${bestRank ? bestRank + '등' : '-'}</div></div>`;

    if (!list.length) {
      $('ticketsList').innerHTML = '<div class="muted-box" style="text-align:center;padding:30px">저장한 기록이 없습니다. 생성 후 <b>구매 기록 저장</b>을 눌러보세요.</div>';
      return;
    }
    $('ticketsList').innerHTML = list.map((t) => {
      const d = drawByRound.get(t.round);
      const rows = t.games.map((g, i) => {
        const r = d ? scoreGame(g, d) : null;
        const hit = r ? new Set(g.filter((n) => d.numbers.indexOf(n) >= 0)) : new Set();
        return `<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:6px 0;border-top:1px solid rgba(255,255,255,.05)">
          <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap">
            <b style="color:#8d9dbb;width:16px">${String.fromCharCode(65 + i)}</b>
            ${g.map((n) => ball(n, 'ball-sm ' + (r ? (hit.has(n) ? 'ball-hit' : 'ball-dim') : ''))).join('')}
          </div>
          <span class="badge ${r && r.rank ? 'badge-gold' : ''}">${r ? (r.rank ? r.rank + '등' : r.m + '개') : '대기'}</span>
        </div>`;
      }).join('');
      return `<div class="game-card">
        <div class="game-head">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <b>제 ${t.round}회</b><span class="badge">${t.strategy}</span>
            ${d ? '<span class="badge badge-green">채점 완료</span>' : '<span class="badge">추첨 대기</span>'}
            <span style="font-size:11px;color:#8d9dbb">${t.createdAt}</span>
            ${t.memo ? `<span style="font-size:11px;color:#cbd5e1">📝 ${t.memo}</span>` : ''}
          </div>
          <button class="btn btn-sm btn-danger" data-del="${t.id}">삭제</button>
        </div>
        ${d ? `<div style="font-size:11.5px;color:#8d9dbb;margin:4px 0 6px;display:flex;gap:3px;align-items:center;flex-wrap:wrap">당첨 ${balls(d.numbers, 'ball-sm')} + ${ball(d.bonus, 'ball-sm')}</div>` : ''}
        ${rows}
      </div>`;
    }).join('');
    $('ticketsList').querySelectorAll('[data-del]').forEach((b) => {
      b.addEventListener('click', () => {
        if (!confirm('이 기록을 삭제할까요?')) return;
        setTickets(getTickets().filter((x) => String(x.id) !== b.dataset.del));
        loadTickets(); toast('삭제되었습니다');
      });
    });
  }

  /* ------------------------------------------------------------ analysis */
  function renderKpis() {
    const s = A.summary;
    $('analysisKpis').innerHTML = `
      <div class="kpi"><div class="kpi-label">누적 분석 회차</div><div class="kpi-val">${s.total_draws.toLocaleString()}</div><div class="kpi-sub">1회 ~ ${s.latest_round}회</div></div>
      <div class="kpi"><div class="kpi-label">카이제곱 균등성 p</div><div class="kpi-val">${s.chi_p_value}</div><div class="kpi-sub">χ²=${s.chi_square} · 0.05↑ 균등</div></div>
      <div class="kpi"><div class="kpi-label">엔트로피 비율</div><div class="kpi-val">${s.entropy_ratio}%</div><div class="kpi-sub">${s.entropy} / ${s.max_entropy} bits</div></div>
      <div class="kpi"><div class="kpi-label">평균 이월수 / 이웃수</div><div class="kpi-val">${s.avg_carryover} / ${s.avg_neighbor}</div><div class="kpi-sub">${s.ml_engine}</div></div>`;
  }

  function renderMetricSelect() {
    const metrics = [['ensemble', '통합 앙상블 점수'], ...WEIGHTS.map(([k, l]) => [k, l])];
    $('chartMetricSelect').innerHTML = metrics.map(([k, l]) => `<option value="${k}">${l}</option>`).join('');
    $('chartMetricSelect').addEventListener('change', () => renderScoreChart());
  }

  function renderAnalysisTab() {
    renderScoreChart();
    renderGapsChart();
    renderPairs();
    renderOmr();
    renderDistCharts();
    renderScoreTable();
  }

  function renderScoreChart() {
    const metric = $('chartMetricSelect').value;
    const stats = A.number_stats;
    const c = $('chartScores');
    c._fmt = (v) => v.toFixed(1) + '점';
    drawBars(c, {
      labels: stats.map((d) => d.num), values: stats.map((d) => d.scores[metric]),
      colorAt: decadeColor, max: 100, padL: 28,
    });
  }
  function renderGapsChart() {
    const stats = A.number_stats;
    const maxV = Math.max.apply(null, stats.map((d) => Math.max(d.current_gap, d.avg_gap))) * 1.1;
    const c = $('chartGaps');
    c._fmt = (v) => v + '회';
    drawBars(c, {
      labels: stats.map((d) => d.num), values: stats.map((d) => d.current_gap),
      colorAt: () => 'rgba(56,189,248,.85)', max: maxV, padL: 28,
      lineValues: stats.map((d) => d.avg_gap), lineColor: '#f5b21a',
    });
  }
  function renderPairs() {
    document.querySelector('#tableTopPairs tbody').innerHTML = A.top_pairs.map((p) => `
      <tr><td><span style="display:inline-flex;gap:3px">${ball(p.n1, 'ball-sm')}${ball(p.n2, 'ball-sm')}</span></td>
      <td><b>${p.count}</b></td><td style="color:#34d399;font-weight:800">+${p.pmi}</td></tr>`).join('');
    document.querySelector('#tableMarkovTop tbody').innerHTML = A.markov_top.map((m, i) => `
      <tr><td>${i + 1}</td><td>${ball(m.num, 'ball-sm')}</td><td><b>${m.prob}%</b></td>
      <td style="color:#38bdf8;font-weight:800">${m.score}</td></tr>`).join('');
  }
  function renderOmr() {
    $('omrHeatmap').innerHTML = A.omr_grid.flat().map((cell) => {
      if (!cell) return '<div class="omr-cell" style="opacity:.12">–</div>';
      const a = (0.10 + (cell.ensemble / 100) * 0.62).toFixed(2);
      return `<div class="omr-cell" style="background:rgba(56,189,248,${a})" title="번호 ${cell.num} · 앙상블 ${cell.ensemble} · Gap ${cell.gap}">
        <div class="n">${cell.num}</div><div class="s">${cell.ensemble}</div></div>`;
    }).join('');
  }
  function renderDistCharts() {
    const d = A.distributions;
    const c1 = $('chartSum');
    c1._fmt = (v) => v + '회';
    drawBars(c1, { labels: d.sum.map((x) => x.label), values: d.sum.map((x) => x.count), rotate: true, colorAt: () => 'rgba(245,178,26,.9)', padL: 26, xEvery: 3 });
    const c2 = $('chartAc');
    c2._fmt = (v) => v + '회';
    drawBars(c2, { labels: d.ac.map((x) => x.label), values: d.ac.map((x) => x.count), colorAt: () => 'rgba(16,185,129,.9)', padL: 26 });
    const c3 = $('chartOe');
    c3._fmt = (v) => v + '회';
    drawBars(c3, { labels: d.odd_even.map((x) => x.label), values: d.odd_even.map((x) => x.count), rotate: true, colorAt: () => 'rgba(167,139,250,.9)', padL: 26, xEvery: 2 });
    const c4 = $('chartZone');
    c4._fmt = (v) => v + '개';
    drawBars(c4, { labels: d.zone_totals.map((x) => x.label), values: d.zone_totals.map((x) => x.count), colorAt: () => 'rgba(56,189,248,.9)', padL: 30 });
  }
  function renderScoreTable() {
    const rows = A.number_stats.slice();
    const get = (r, k) => (k in r ? r[k] : r.scores[k]);
    rows.sort((a, b) => currentSort.desc ? get(b, currentSort.key) - get(a, currentSort.key) : get(a, currentSort.key) - get(b, currentSort.key));
    document.querySelector('#tableAllNumbers tbody').innerHTML = rows.map((r) => `
      <tr>
        <td>${ball(r.num, 'ball-sm')}</td>
        <td style="color:#fbbf24;font-weight:900">${r.scores.ensemble}</td>
        <td>${r.total_count}</td>
        <td style="color:${r.z_score >= 0 ? '#34d399' : '#f87171'}">${r.z_score >= 0 ? '+' : ''}${r.z_score}</td>
        <td>${r.recent_10}</td><td>${r.recent_30}</td>
        <td><b>${r.current_gap}</b></td><td>${r.avg_gap}</td>
        <td>${r.scores.gap_overdue}</td><td>${r.scores.carry_neighbor}</td><td>${r.scores.ema_momentum}</td>
        <td>${r.scores.markov}</td><td>${r.scores.cooccurrence}</td><td>${r.scores.bayesian}</td>
        <td>${r.scores.ml}</td><td>${r.scores.nakcheom_zone}</td><td>${r.scores.regression_cycle}</td>
        <td>${r.scores.nine_palace}</td><td>${r.scores.ending_digit_flow}</td><td>${r.scores.three_split}</td><td>${r.scores.bonus_link}</td>
      </tr>`).join('');
  }

  /* ------------------------------------------------------------ history */
  function renderHistory(offset) {
    historyOffset = offset;
    const search = parseInt($('historySearchNum').value, 10);
    let list = draws.slice().reverse();
    if (search >= 1 && search <= 45) list = list.filter((d) => d.numbers.indexOf(search) >= 0 || d.bonus === search);
    const total = list.length;
    const page = list.slice(offset, offset + 40);
    document.querySelector('#tableDraws tbody').innerHTML = page.map((d) => `
      <tr><td><b>${d.round}</b></td><td>${d.date}</td>
      <td><div style="display:flex;gap:3px;justify-content:center">${balls(d.numbers, 'ball-sm')}</div></td>
      <td>${ball(d.bonus, 'ball-sm')}</td>
      <td>${d.winners}명</td><td>${fmtKrw(d.prize)}</td></tr>`).join('');
    $('drawsPagination').innerHTML = `
      <span>${total.toLocaleString()}회차 중 ${total ? offset + 1 : 0}~${Math.min(offset + 40, total)}</span>
      <div class="row-gap">
        <button class="btn btn-sm" ${offset > 0 ? '' : 'disabled'} data-page="${Math.max(0, offset - 40)}">◀ 이전</button>
        <button class="btn btn-sm" ${offset + 40 < total ? '' : 'disabled'} data-page="${offset + 40}">다음 ▶</button>
      </div>`;
    $('drawsPagination').querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => renderHistory(+b.dataset.page)));
  }

  /* ------------------------------------------------------------ filter backtest */
  async function runFilterBt() {
    const box = $('filterResult');
    box.innerHTML = '<div class="muted-box">⏳ 1,252회 생존율 + 25,000회 몬테카를로 계산 중…</div>';
    await sleep(30);
    const f = readFilterInputs();
    const r = E.runFilterBacktest(draws, f, 25000);
    const prof = E.historicalProfile(draws);
    box.innerHTML = `
      <div class="kpis" style="margin-top:12px">
        <div class="kpi"><div class="kpi-label">역대 1등 생존율</div><div class="kpi-val" style="color:${r.survival_rate_pct >= 80 ? '#34d399' : r.survival_rate_pct >= 60 ? '#fbbf24' : '#f87171'}">${r.survival_rate_pct}%</div><div class="kpi-sub">${r.survived_draws}/${r.total_draws}회 통과 · 최근100 ${r.recent_100_survival_pct}%</div></div>
        <div class="kpi"><div class="kpi-label">공간 압축률</div><div class="kpi-val" style="color:#38bdf8">${r.compression_rate_pct}%</div><div class="kpi-sub">남은 조합 ${r.remaining_combos.toLocaleString()}</div></div>
        <div class="kpi"><div class="kpi-label">1등 밀도 배수</div><div class="kpi-val">${r.density_lift}x</div><div class="kpi-sub">생존율 ÷ 통과율</div></div>
        <div class="kpi"><div class="kpi-label">1등 확률 영향</div><div class="kpi-val" style="font-size:15px">없음</div><div class="kpi-sub">서로 다른 5게임이면 항상 5/8,145,060</div></div>
      </div>
      <div class="hint">${r.density_lift >= 1.05 ? '✅ 이 필터는 역대 1등을 공간 축소 비율보다 더 많이 통과시킵니다(1등 밀도 ' + r.density_lift + 'x).' : r.density_lift >= 0.98 ? '➖ 이 필터는 1등 밀도가 거의 중립입니다(' + r.density_lift + 'x). 공간만 줄고 1등 포착은 그대로입니다.' : '⚠️ 이 필터는 역대 1등을 공간 축소 비율보다 더 많이 탈락시킵니다(1등 밀도 ' + r.density_lift + 'x). 소액 등수는 늘 수 있지만 1등 조합을 걸러낼 위험이 큽니다.'}</div>
      <div class="hint">역대 1등 평균: 합계 ${prof.sum_p50} (5~95% ${prof.sum_p05}~${prof.sum_p95}) · AC ${prof.ac_p50} (5%컷 ${prof.ac_p05}) · 홀수 ${prof.odd_min}~${prof.odd_max}개 · 연번 95%컷 ${prof.consec_p95}쌍.</div>
      <div class="hint">탈락 사유: 합계 ${r.failed_reasons.sum} · AC ${r.failed_reasons.ac} · 홀짝 ${r.failed_reasons.oe} · 고저 ${r.failed_reasons.lh} · 연번 ${r.failed_reasons.consec} · 동끝수 ${r.failed_reasons.ending} · 멸구간 ${r.failed_reasons.empty_zone}</div>`;
  }

  async function checkCombo() {
    const raw = $('checkComboInput').value;
    const nums = raw.split(/[^0-9]+/).map(Number).filter((x) => x >= 1 && x <= 45);
    if (new Set(nums).size !== 6) { toast('1~45 번호 6개를 입력하세요'); return; }
    const r = E.checkCombo(nums, draws, A);
    const sim = r.history_simulation;
    const hits = sim.top_hits.length ? sim.top_hits.map((h) => `<div style="font-size:11.5px;margin-top:3px">제 ${h.round_no}회 (${h.draw_date}) — <b style="color:#fbbf24">${h.rank}등</b></div>`).join('')
      : '<div style="font-size:11.5px;color:#8d9dbb">역대 1~3등 적중 이력 없음</div>';
    $('checkComboResult').innerHTML = `
      <div style="display:flex;gap:4px;margin:12px 0 10px;flex-wrap:wrap">${balls(r.numbers, 'ball-lg')}</div>
      <div class="game-metrics">
        <span class="pill">합계 <b>${r.sum}</b></span><span class="pill">AC <b>${r.ac}</b></span>
        <span class="pill">홀짝 <b>${r.odd_even}</b></span><span class="pill">고저 <b>${r.low_high}</b></span>
        <span class="pill">연번 <b>${r.consec_pairs}쌍</b></span><span class="pill">소수 <b>${r.prime_count}</b></span>
        <span class="pill">끝수합 <b>${r.ending_sum}</b></span><span class="pill">궁합 <b>${r.synergy_pmi}</b></span>
        <span class="pill">독식지수 <b>${r.contrarian_score}</b></span><span class="pill">인기도 <b>${r.popularity_index}</b></span>
      </div>
      <div class="game-metrics" style="margin-top:10px">
        <span class="badge badge-gold">1등 ${sim.rank_counts[1]}</span><span class="badge badge-gold">2등 ${sim.rank_counts[2]}</span>
        <span class="badge badge-green">3등 ${sim.rank_counts[3]}</span><span class="badge">4등 ${sim.rank_counts[4]}</span>
        <span class="badge">5등 ${sim.rank_counts[5]}</span>
      </div>
      <div style="margin-top:8px">${hits}</div>`;
  }

  /* ------------------------------------------------------------ optimizer */
  async function runOpt() {
    const btn = $('btnRunOpt'); const box = $('optResultArea');
    btn.disabled = true; btn.textContent = '계산 중…';
    box.innerHTML = '<div class="muted-box">⏳ 워크포워드 채점 + 가중치 탐색 중…</div>';
    await sleep(40);
    try {
      const win = +$('optWindow').value, k = +$('optTopK').value, obj = $('optObjective').value;
      const d = E.optimizeWeights(drawArr, bonusArr, win, k, obj);
      lastOptimized = d;
      const rows = d.methods.map((m, i) => `
        <tr><td>${i + 1}</td><td style="text-align:left;font-weight:700">${m.name}</td>
        <td style="color:#fbbf24;font-weight:800">${m.hit6}</td><td style="color:#34d399">${m.hit6_5}</td>
        <td>${m.hit4plus}</td><td><b>${m.avg_hits}</b></td>
        <td style="color:${m.lift >= 1.05 ? '#34d399' : m.lift >= 1 ? '#38bdf8' : '#f87171'};font-weight:800">${m.lift}x</td>
        <td>${m.opt_weight}</td></tr>`).join('');
      box.innerHTML = `
        <div class="kpis" style="margin:10px 0">
          <div class="kpi"><div class="kpi-label">검증 구간</div><div class="kpi-val" style="font-size:15px">${d.from_round + 1}~${d.to_round + 1}회</div><div class="kpi-sub">${d.window}회 · 상위 ${d.top_k}개</div></div>
          <div class="kpi"><div class="kpi-label">최적 가중치 성적</div><div class="kpi-val" style="font-size:15px">6/6 ${d.optimized_perf.hit6} · 5+ ${d.optimized_perf.hit6_5}</div><div class="kpi-sub">평균 ${d.optimized_perf.avg_hits} (리프트 ${d.optimized_perf.lift}x)</div></div>
        </div>
        <div class="row-gap"><button class="btn btn-sm btn-green" id="btnApplyOpt">✅ 생성기에 적용</button></div>
        <div class="hint">⚠️ 최적 가중치는 <b>같은 구간을 보고 고르기 때문에</b> 성적이 실제보다 좋게 나옵니다(과최적화). 위 ‘기본 균형 가중치’ 성적과 함께 비교하세요.</div>
        <div class="table-wrap short" style="margin-top:10px"><table class="bt-table">
          <thead><tr><th>#</th><th style="text-align:left">분석법</th><th>6/6</th><th>5+</th><th>4+</th><th>평균</th><th>리프트</th><th>가중치</th></tr></thead>
          <tbody>${rows}</tbody></table></div>`;
      $('btnApplyOpt').addEventListener('click', () => { applyWeights(d.optimized_weights); toast('최적 가중치를 생성기에 적용했습니다'); });
    } catch (e) {
      box.innerHTML = '<div class="muted-box" style="color:#f87171">오류: ' + e.message + '</div>';
    } finally {
      btn.disabled = false; btn.textContent = '실행';
    }
  }

  async function quickOpt() {
    const btns = [$('btnQuickOpt')];
    btns.forEach((b) => { if (b) { b.disabled = true; b.textContent = '⏳ 계산 중…'; } });
    await sleep(20);
    try {
      const d = E.optimizeWeights(drawArr, bonusArr, 50, 18, 'jackpot');
      lastOptimized = d;
      applyWeights(d.optimized_weights);
      toast(`최근 50회 최적 가중치 적용 (5+ ${d.optimized_perf.hit6_5}회, 리프트 ${d.optimized_perf.lift}x)`, 3000);
    } catch (e) { toast('오류: ' + e.message); }
    finally { btns.forEach((b) => { if (b) { b.disabled = false; b.textContent = '⚡ 최근 50회 최적 자동배치'; } }); }
  }

  /* ------------------------------------------------------------ comparison backtest */
  function renderBtStrategyChips() {
    $('btStrategyChips').innerHTML = E.BACKTEST_STRATEGIES.map((s) => `
      <label class="chip-btn" style="display:inline-flex;gap:6px;align-items:center">
        <input type="checkbox" data-bt-strat="${s.key}" checked style="width:14px;height:14px;accent-color:#f5b21a">${s.name}
      </label>`).join('');
  }

  async function runComparison() {
    const keys = Array.from(document.querySelectorAll('[data-bt-strat]')).filter((c) => c.checked).map((c) => c.dataset.btStrat);
    if (!keys.length) { toast('전략을 하나 이상 선택하세요'); return; }
    const rangeVal = $('btRange').value;
    const numGames = +$('btGames').value;
    let fromRound = latest.round - 50 + 1;
    let light = false;
    if (rangeVal === 'all') { fromRound = 111; light = true; }
    else if (rangeVal === 'custom') { fromRound = Math.max(111, Math.min(latest.round, +$('btFromRound').value || 111)); }
    else { fromRound = Math.max(111, latest.round - (+rangeVal) + 1); }

    const btn = $('btnRunBt'); const prog = $('btProgress'); const out = $('btResult');
    btn.disabled = true; prog.classList.remove('hide');
    prog.querySelector('i').style.width = '2%'; prog.querySelector('span').textContent = '준비 중…';
    out.innerHTML = '<div class="muted-box">⏳ 워크포워드 점수판을 만드는 중…</div>';
    await sleep(60);

    let bt;
    try {
      bt = E.createBacktest(drawArr, bonusArr, { fromRound, numGames, strategies: keys, light });
    } catch (e) {
      out.innerHTML = '<div class="muted-box" style="color:#f87171">오류: ' + e.message + '</div>';
      btn.disabled = false; prog.classList.add('hide'); return;
    }
    out.innerHTML = `<div class="muted-box">제 ${bt.fromRound}~${bt.toRound}회 · ${bt.totalRounds}회차 × ${keys.length}개 전략을 검증 중…</div>`;

    let guard = 0;
    for (;;) {
      const s = bt.step();
      if (s.done) break;
      if (++guard % 2 === 0) {
        const pct = Math.round(s.progress * 100);
        prog.querySelector('i').style.width = pct + '%';
        prog.querySelector('span').textContent = `제 ${s.round}회 검증 중 · ${pct}%`;
        await sleep(0);
      }
    }
    prog.querySelector('i').style.width = '100%';
    prog.querySelector('span').textContent = '완료';
    setTimeout(() => prog.classList.add('hide'), 700);
    btn.disabled = false;
    const r = bt.result();
    renderBtResult(r);
  }

  function renderBtResult(r) {
    const rows = r.strategies.map((s) => {
      const d = s.bestMatchDist;
      return `<tr>
        <td class="name">${s.name}</td>
        <td style="color:#fbbf24;font-weight:800">${s.ranks[1]}</td>
        <td>${s.ranks[2]}</td><td>${s.ranks[3]}</td><td>${s.ranks[4]}</td><td>${s.ranks[5]}</td>
        <td>${d[3]}</td><td>${d[4]}</td><td>${d[5]}</td><td>${d[6]}</td>
        <td>${fmtKrw(s.prize)}</td>
        <td style="color:${s.roi >= 100 ? '#34d399' : s.roi >= 30 ? '#fbbf24' : '#f87171'};font-weight:800">${s.roi}%</td>
      </tr>`;
    }).join('');

    const details = r.strategies.map((s) => {
      const rows2 = s.rows.slice().reverse().slice(0, 40).map((x) => `
        <tr><td>${x.round}</td><td>${x.date}</td><td>${x.bestMatch}개</td>
        <td>${x.rank ? '<b style="color:#fbbf24">' + x.rank + '등</b>' : '낙첨'}</td>
        <td>${x.prize ? fmtKrw(x.prize) : '-'}</td></tr>`).join('');
      return `<details class="fold" style="margin-top:8px">
        <summary>${s.name} · 회차별 상세 (최근 40회)</summary>
        <div class="table-wrap short" style="margin-top:8px"><table class="bt-table">
          <thead><tr><th>회차</th><th>추첨일</th><th>최대 일치</th><th>등수</th><th>당첨금</th></tr></thead>
          <tbody>${rows2}</tbody></table></div></details>`;
    }).join('');

    $('btResult').innerHTML = `
      <div class="hint" style="margin:10px 0">검증 구간 <b>제 ${r.fromRound}~${r.toRound}회 (${r.rounds}회차)</b> · 회차당 ${r.numGames}게임 · 투자금 ${(r.rounds * r.numGames * 1000).toLocaleString()}원(전략별 동일)</div>
      <div class="table-wrap"><table class="bt-table">
        <thead><tr><th style="text-align:left">전략</th><th>1등</th><th>2등</th><th>3등</th><th>4등</th><th>5등</th>
        <th>3개+</th><th>4개+</th><th>5개+</th><th>6개</th><th>당첨금</th><th>ROI</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <div class="hint">‘3개+’는 그 회차 5게임 중 최소 한 게임이 3개 이상 맞은 회차 수입니다. 1등 당첨금은 해당 회차 실제 1등 당첨금, 2~5등은 고정 추정액(5,500만/150만/5만/5천원)을 적용했습니다.</div>
      ${details}`;
  }

  /* ------------------------------------------------------------ tabs & binds */
  function bindAll() {
    document.querySelectorAll('.nav-tab').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('.nav-tab').forEach((x) => x.classList.toggle('active', x === b));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === b.dataset.tab));
        if (b.dataset.tab === 'tab-analysis') renderAnalysisTab();
        if (b.dataset.tab === 'tab-tickets') loadTickets();
        if (b.dataset.tab === 'tab-history') renderHistory(0);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    $('genNumGames').addEventListener('input', (e) => {
      const v = Math.max(1, Math.min(20, parseInt(e.target.value || '5', 10)));
      $('genCostLabel').textContent = `= ${(v * 1000).toLocaleString()}원`;
      $('heroGames').textContent = v;
      $('heroCost').textContent = (v * 1000).toLocaleString() + '원';
      $('heroOdds').textContent = '1/' + E.firstPrizeOdds(v).oneIn.toLocaleString();
    });
    $('btnGenerate').addEventListener('click', generate);
    $('btnCopyAll').addEventListener('click', copyAll);
    $('btnShare').addEventListener('click', shareGames);
    $('btnSaveTicket').addEventListener('click', saveTicket);
    $('btnQuickOpt').addEventListener('click', quickOpt);
    $('btnReloadTickets').addEventListener('click', loadTickets);
    $('btnHistorySearch').addEventListener('click', () => renderHistory(0));
    $('btnHistoryAll').addEventListener('click', () => { $('historySearchNum').value = ''; renderHistory(0); });
    $('btnRunFilterBt').addEventListener('click', runFilterBt);
    $('btnCheckCombo').addEventListener('click', checkCombo);
    $('btnRunOpt').addEventListener('click', runOpt);
    $('btnRunBt').addEventListener('click', runComparison);

    document.querySelectorAll('#pickModeSeg .seg-btn').forEach((b) => {
      b.addEventListener('click', () => {
        if (b.dataset.mode === 'clear') { fixedSet.clear(); excludedSet.clear(); paintPicker(); return; }
        pickMode = b.dataset.mode;
        document.querySelectorAll('#pickModeSeg .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      });
    });

    document.querySelectorAll('[data-preset]').forEach((b) => {
      b.addEventListener('click', () => {
        const p = b.dataset.preset;
        if (p === 'balanced') applyFilters(E.DEFAULT_FILTERS);
        else if (p === 'open') applyFilters(E.openFilters());
        else if (p === 'history90') applyFilters(E.historyFilters(draws));
        toast('필터 프리셋 적용');
      });
    });

    document.querySelectorAll('[data-preset-w]').forEach((b) => {
      b.addEventListener('click', () => {
        const p = b.dataset.presetW;
        if (p === 'default') applyWeights(E.DEFAULT_WEIGHTS);
        if (p === 'hot') applyWeights({ freq_all: 15, recent_hot: 40, recent_cold: 0, gap_overdue: 5, carry_neighbor: 15, ema_momentum: 30, markov: 10, cooccurrence: 10, bayesian: 10, ml: 10 });
        if (p === 'overdue') applyWeights({ freq_all: 5, recent_hot: 0, recent_cold: 30, gap_overdue: 45, carry_neighbor: 5, ema_momentum: 0, markov: 15, cooccurrence: 10, bayesian: 10, ml: 10 });
        if (p === 'ml') applyWeights({ freq_all: 5, recent_hot: 10, recent_cold: 0, gap_overdue: 10, carry_neighbor: 10, ema_momentum: 10, markov: 40, cooccurrence: 15, bayesian: 20, ml: 45 });
      });
    });

    document.querySelectorAll('#tableAllNumbers th').forEach((th) => {
      th.addEventListener('click', () => {
        const k = th.dataset.sort;
        currentSort = { key: k, desc: currentSort.key === k ? !currentSort.desc : k !== 'num' };
        renderScoreTable();
      });
    });

    $('btRange').addEventListener('change', (e) => {
      $('btCustomWrap').classList.toggle('hide', e.target.value !== 'custom');
      const map = { 30: '30회', 50: '50회', 100: '100회', 200: '200회', 300: '300회', all: '전체', custom: '직접' };
      $('btnRunBt').textContent = e.target.value === 'all' ? '⚡ 전체 백테스트 (오래 걸림)' : '⚡ 비교 백테스트 실행';
    });

    $('modalClose').addEventListener('click', () => $('modal').classList.add('hide'));
    $('modalCopy').addEventListener('click', async () => {
      const t = $('modalText'); t.select();
      try { await navigator.clipboard.writeText(t.value); toast('복사 완료'); } catch (_) { document.execCommand('copy'); toast('복사 완료'); }
    });
    $('modal').addEventListener('click', (e) => { if (e.target === $('modal')) $('modal').classList.add('hide'); });

    let rz;
    window.addEventListener('resize', () => {
      clearTimeout(rz);
      rz = setTimeout(() => { if ($('tab-analysis').classList.contains('active')) { renderScoreChart(); renderGapsChart(); renderDistCharts(); } }, 150);
    });
  }

  boot();
})();
