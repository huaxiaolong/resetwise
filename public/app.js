(() => {
  'use strict';

  const MINUTE = 60_000;
  const DAY = 24 * 60;
  const MAX_RESETS = 3;
  const EPSILON = 1e-7;
  const tiers = {
    plus: { name: 'Plus', weeklyWeight: 10 },
    pro100: { name: 'Pro 100', weeklyWeight: 100 },
    pro200: { name: 'Pro 200', weeklyWeight: 200 },
    pro500: { name: 'Pro 500', weeklyWeight: 500 },
  };
  const SERVICE_ERROR = '计算服务暂时不可用，请重试。';
  const failedChoice = { error: '备选时段检查失败，可以重试。' };
  const canAdjust = choice => Boolean(choice && !choice.pending);
  const copy = window.ResetwiseCopy;
  const { t } = copy;
  const get = id => document.getElementById(id);
  const form = get('settings');
  const announcements = get('announcements');
  const addReset = get('add-reset');
  const continuousOnly = get('renew-continuous-only');
  const cardFields = get('cards');
  const resultBody = get('result-body');
  const resultStatus = get('result-status');
  const recalculate = get('recalculate');
  const ticketActions = get('ticket-actions');
  const adjustmentPanel = get('plan-adjustment');
  const restorePlan = get('restore-plan');
  const chartRestore = get('chart-restore');
  const usageDetails = get('usage-details');
  const planChart = get('plan-chart');
  const chartTooltip = get('plan-chart-tooltip');
  const chartDialog = get('chart-dialog');
  const chartExpand = get('chart-expand');
  const allowLowerQuota = get('allow-lower-quota');
  const resultsPanel = planChart.closest('.results');
  const planShortcut = get('plan-shortcut');
  const exampleButton = get('load-example');
  const languageButton = get('language-toggle');
  const pendingRequests = new Map();
  const prefilledTimes = new Map();
  const removedAnnouncements = new Set();
  let resetCatalog = [];
  let catalogLoad;
  let catalogFailed = false;
  let bulletinMinute;
  let useCatalogDefaults = false;
  let prefilledZone;
  let dayFormat, fullDateFormat, clockFormat, offsetClockFormat, percentFormat;
  let nextAnnouncement = 0;
  let nextCard = 0;
  let revision = 0;
  let example = true;
  let lastPlan = null;
  let originalPlan = null;
  let activeChoices = null;
  let adjustment = null;
  let cardMove = null;
  let restoringCollapsedCardFocus = false;
  let cardWindowCache = new WeakMap();
  let standardShortEnabled;
  let switchShortEnabled;
  let chartTipAnchor = null;
  let chartTipTimer;
  let lastError = null;
  let statusLabels = ['正在载入示例', '正在计算'];

  const mode = () => form.elements.mode.value;
  const renewalMode = () => form.elements.renewal.value;
  const number = id => get(id).valueAsNumber;
  const text = (id, value) => { get(id).textContent = value; };
  const quotaPercent = value => value > 0 && value < 0.01 ? '<0.01%' : percentFormat.format(value / 100);
  const dateAt = at => new Date(at * MINUTE);
  function dateLabel(at, clock = clockFormat) {
    const date = dateAt(at);
    const formatter = date.getFullYear() === new Date().getFullYear() ? dayFormat : fullDateFormat;
    return formatter.format(date) + ' ' + clock.format(date);
  }
  function windowLabel(period) {
    const start = dateAt(period.start);
    const end = dateAt(period.end);
    const offsetChanges = start.getTimezoneOffset() !== end.getTimezoneOffset()
      || [period.start, period.end].some(at =>
        dateAt(at - DAY).getTimezoneOffset() !== dateAt(at + DAY).getTimezoneOffset());
    const clock = offsetChanges ? offsetClockFormat : clockFormat;
    const from = dateLabel(period.start, clock);
    if (period.start === period.end) return from;
    if (start.toDateString() === end.toDateString()) {
      return from + '–' + clock.format(end);
    }
    return from + ' – ' + dateLabel(period.end, clock);
  }
  function localValue(date) {
    const pad = number => String(number).padStart(2, '0');
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
      + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }
  function dateFromInput(id) {
    const value = get(id).value;
    const imported = prefilledTimes.get(id);
    return imported?.value === value ? dateAt(imported.at) : new Date(value);
  }
  function timestamp(id) {
    const field = get(id);
    const value = field.value;
    if (!value || field.disabled) return null;
    const date = dateFromInput(id);
    if (Number.isNaN(date.getTime()) || localValue(date) !== value) {
      throw Object.assign(new RangeError('请输入该时区中有效的日期和分钟。'), { field: id });
    }
    return date.getTime() / MINUTE;
  }

  function showFields(id, enabled) {
    const element = get(id);
    const hidden = !enabled;
    if (element.hidden !== hidden) element.hidden = hidden;
    for (const field of element.querySelectorAll('input, select')) {
      if (field.disabled !== hidden) field.disabled = hidden;
    }
  }

  function syncShortToggle(switching) {
    const toggle = get('short-enabled');
    if (switching && standardShortEnabled === undefined) {
      standardShortEnabled = toggle.checked;
      toggle.checked = switchShortEnabled ?? (get('tier-from').value === 'plus' && toggle.checked);
    } else if (!switching && standardShortEnabled !== undefined) {
      switchShortEnabled = toggle.checked;
      toggle.checked = standardShortEnabled;
      standardShortEnabled = undefined;
    }
    return toggle.checked;
  }

  function syncForm() {
    if (bulletinMinute !== Math.floor(Date.now() / MINUTE)) renderBulletin();
    const healthy = mode() === 'healthy';
    const renewal = renewalMode();
    const switching = renewal === 'switch';
    const short = syncShortToggle(switching);
    const ios = get('subscription-ios').checked;
    const grace = ios ? number('grace-days') : 0;
    const renew = renewal === 'renew' || switching;
    const days = get('renew-days').value;
    const recorded = dateFromInput('snapshot').getTime();
    const paidEnd = dateFromInput('subscription-end');
    const changeAt = dateFromInput('tier-at');
    const termStart = switching && Number.isFinite(changeAt.getTime()) ? changeAt : paidEnd;
    const endDay = termStart.getDate();
    const expiry = paidEnd.getTime() + Math.round(grace * DAY) * MINUTE;
    const current = !(expiry <= (Number.isFinite(recorded) ? recorded : Math.floor(Date.now() / MINUTE) * MINUTE));
    syncCatalogDefaults(Number.isFinite(recorded) ? recorded / MINUTE : Math.floor(Date.now() / MINUTE));
    const count = announcements.children.length;
    showFields('awake-hours', healthy);
    showFields('weekly-fields', current);
    showFields('long-start-field', current);
    showFields('short-fields', short);
    showFields('short-balance-field', short && current);
    showFields('short-refresh-field', short && current);
    showFields('grace-fields', ios);
    showFields('renew-fields', renew);
    showFields('continuous-renewal-field', renew && !switching);
    showFields('tier-change-fields', switching);
    showFields('tier-short-field', switching && get('tier-to').value === 'plus');
    const monthEnd = endDay < 31 && endDay === new Date(termStart.getFullYear(), termStart.getMonth() + 1, 0).getDate();
    showFields('billing-day-field', renew && current && !days && (monthEnd || (prefilledZone && get('billing-day').value)));
    exampleButton.textContent = t(example ? '填写我的额度' : '载入示例');
    text('short-note', t(short ? '已启用' : '未启用'));
    const subscriptionNotes = [];
    if (ios) subscriptionNotes.push(grace > 0 ? t('iOS · +{days} 天', { days: grace }) : 'iOS');
    if (renew) {
      const term = days ? t('续订 {days} 天', { days }) : t('按月续订');
      subscriptionNotes.push(!switching && continuousOnly.checked ? t('只连续续订') : term);
    }
    text('subscription-note', subscriptionNotes.join(' · '));
    text('reset-note', `${count} / ${MAX_RESETS}`);
    get('catalog-scope').hidden = !announcements.querySelector('[data-announcement-id]');
    addReset.disabled = count >= MAX_RESETS;
    [...announcements.children].forEach((row, index) => {
      row.querySelector('legend').textContent = t('公告 {number}', { number: index + 1 });
      if (row.dataset.announcementId && row.dataset.catalogDefault) {
        row.querySelector('legend').textContent += ' · ' + t('预填');
      }
      row.querySelector('button').setAttribute('aria-label', t('移除公告 {number}', { number: index + 1 }));
    });
    [...cardFields.children].forEach((row, index) => {
      const number = index + 1;
      row.querySelector('label span').textContent = t('第 {number} 张到期', { number });
      row.querySelector('button').setAttribute('aria-label', t('移除第 {number} 张重置卡', { number }));
    });
  }

  function formInput() {
    const extraReset = announcements.children[MAX_RESETS];
    if (extraReset) {
      throw Object.assign(new RangeError(`最多可添加 ${MAX_RESETS} 条自动重置公告。`),
        { field: extraReset.querySelector('[data-key="time"]').id });
    }
    for (const field of form.elements) {
      if (!field.willValidate || field.validity.valid) continue;
      let message = '请检查此项的值。';
      if (field.validity.badInput) message = '请输入有效的数值或日期。';
      else if (field.validity.valueMissing) message = '请填写此项。';
      else if (field.validity.rangeUnderflow) message = '此项最小为 {min}。';
      else if (field.validity.rangeOverflow) message = '此项最大为 {max}。';
      else if (field.validity.stepMismatch) {
        message = field.type === 'number' ? '请填写整数。' : '请输入精确到分钟的时间。';
      }
      throw Object.assign(new RangeError(message), { field: field.id, values: { min: field.min, max: field.max } });
    }

    function minutes(id) {
      const [hour, minute] = get(id).value.split(':').map(Number);
      return hour * 60 + minute;
    }

    const billingDay = get('billing-day');
    const subscriptionEnd = timestamp('subscription-end');
    const renewal = renewalMode();
    const switching = renewal === 'switch';
    const from = get('tier-from').value;
    const to = get('tier-to').value;
    if (switching && from === to) {
      throw Object.assign(new RangeError('目标套餐需要与当前套餐不同。'), { field: 'tier-to' });
    }
    return {
      timeZone: prefilledZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      snapshot: timestamp('snapshot') ?? Math.floor(Date.now() / MINUTE),
      mode: mode(),
      hours: [minutes('awake-start'), minutes('awake-end')],
      subscription: {
        end: subscriptionEnd,
        channel: get('subscription-ios').checked ? 'ios' : 'web',
        graceDays: get('grace-days').disabled ? 0 : number('grace-days'),
        renew: renewal === 'renew' || switching,
        allowLapse: !switching && (continuousOnly.disabled || !continuousOnly.checked),
        renewDays: get('renew-days').value ? number('renew-days') : null,
        billingDay: billingDay.disabled || !billingDay.value ? null : billingDay.valueAsNumber,
      },
      ...(switching ? { tierChange: { from, to, at: timestamp('tier-at') ?? subscriptionEnd,
        weeklyPercent: number('tier-weekly-percent'),
        ...(to === 'plus' ? { shortAmount: number('tier-short-amount') } : {}) } } : {}),
      long: {
        start: timestamp('long-start'),
        end: timestamp('long-end'),
        remaining: number('long-left'),
      },
      short: get('short-enabled').checked ? {
        end: timestamp('short-end'),
        amount: number('short-amount'),
        remaining: number('short-left'),
      } : null,
      card: { restart: !get('card-preserve').checked },
      cards: [...cardFields.querySelectorAll('input')].map(field => ({ until: timestamp(field.id), field: field.id })),
      resetMode: 'explicit',
      resets: [...announcements.children].map(row => ({
        at: timestamp(row.querySelector('[data-key="time"]').id),
        ...(row.dataset.announcementId && { announcementId: row.dataset.announcementId }),
      })),
    };
  }

  function addCard(value = '') {
    const row = get('card-template').content.firstElementChild.cloneNode(true);
    const input = row.querySelector('input');
    input.id = 'card-until-' + ++nextCard;
    input.value = value;
    row.querySelector('button').addEventListener('click', () => {
      row.remove();
      changed();
      get('add-card').focus();
    });
    copy.apply(row);
    cardFields.append(row);
    return input;
  }

  function addAnnouncement(announcementId) {
    const row = get('announcement-template').content.firstElementChild.cloneNode(true);
    if (announcementId) row.dataset.announcementId = announcementId;
    const timeInput = row.querySelector('[data-key="time"]');
    timeInput.id = 'announcement-' + ++nextAnnouncement;
    row.querySelector('button').addEventListener('click', () => {
      if (row.dataset.announcementId) removedAnnouncements.add(row.dataset.announcementId);
      row.remove();
      changed();
      const target = addReset.disabled ? announcements.lastElementChild.querySelector('button') : addReset;
      target.focus();
    });
    copy.apply(row);
    announcements.append(row);
    return timeInput;
  }

  function syncCatalogDefaults(snapshot) {
    if (!useCatalogDefaults || !resetCatalog.length) return;
    const rows = [...announcements.children];
    const manual = rows.filter(row => !row.dataset.catalogDefault);
    const usedMinutes = new Set(manual.map(row => dateFromInput(row.querySelector('input').id).getTime() / MINUTE));
    const usedIds = new Set([...removedAnnouncements, ...manual.map(row => row.dataset.announcementId)]);
    const defaults = new Map();
    for (const { at, announcementId } of window.ResetwiseUpcomingResets(resetCatalog, snapshot)) {
      if (manual.length + defaults.size >= MAX_RESETS) break;
      if (usedIds.has(announcementId) || usedMinutes.has(at)) continue;
      defaults.set(announcementId, at);
      usedMinutes.add(at);
    }
    for (const row of rows.filter(row => row.dataset.catalogDefault)) {
      const id = row.dataset.announcementId;
      const field = row.querySelector('input');
      if (defaults.get(id) === prefilledTimes.get(field.id)?.at) defaults.delete(id);
      else row.remove();
    }
    for (const [id, at] of defaults) {
      const field = addAnnouncement(id);
      field.closest('fieldset').dataset.catalogDefault = 'true';
      field.value = localValue(dateAt(at));
      prefilledTimes.set(field.id, { value: field.value, at });
    }
  }

  function renderBulletin() {
    const now = Math.floor(Date.now() / MINUTE);
    bulletinMinute = now;
    const next = window.ResetwiseUpcomingResets(resetCatalog, now)[0];
    get('reset-bulletin').hidden = !next && !catalogFailed;
    get('bulletin-error').hidden = !catalogFailed;
    get('next-reset').hidden = !next;
    if (!next) return;

    const newestFirst = [...resetCatalog].reverse().sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
    const entry = newestFirst.find(item => item.id === next.announcementId && Math.floor(Date.parse(item.postedAt) / MINUTE) <= now);
    const date = new Date(entry.resetAt);
    const locale = copy.getLanguage() === 'en' ? 'en-US' : 'zh-CN';
    const time = new Intl.DateTimeFormat(locale, {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
      year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    }).format(date);
    text('next-reset-time', entry.precision === 'approximate' ? t('预计 {time}', { time }) : time);
    const link = get('next-reset-source');
    const url = new URL(entry.sourceUrl);
    link.href = url.href;
    link.setAttribute('aria-label', t('{account} 的 X 帖文', { account: '@' + url.pathname.split('/')[1] }));
  }

  async function loadBulletin() {
    get('retry-bulletin').disabled = true;
    try {
      resetCatalog = await window.ResetwiseUpcomingResets.load();
      catalogFailed = false;
    } catch {
      catalogFailed = true;
    }
    get('retry-bulletin').disabled = false;
    renderBulletin();
    syncForm();
  }

  function clearError() {
    lastError = null;
    const error = get('form-error');
    if (error.dataset.field) {
      const field = get(error.dataset.field);
      field?.removeAttribute('aria-invalid');
      field?.removeAttribute('aria-errormessage');
      delete error.dataset.field;
    }
    error.hidden = true;
  }

  function drawStatus() {
    resultStatus.textContent = t(statusLabels[0]);
    text('shortcut-label', t(statusLabels[1]));
  }

  function setStatus(desktop, mobile = desktop) {
    statusLabels = [desktop, mobile];
    drawStatus();
  }

  function drawError() {
    if (!lastError) return;
    const { message, values, field, service } = lastError;
    text('form-error', t(service || get(field) ? message : '计算失败。请检查输入后重新计算。', values));
  }

  function showError(error) {
    lastError = error;
    resultBody.setAttribute('aria-busy', 'false');
    resultBody.dataset.stale = 'true';
    setStatus(error.service && !error.field ? '待计算' : '请检查计算条件');
    recalculate.hidden = resultBody.hidden;
    const notice = get('form-error');
    const field = get(error.field);
    drawError();
    notice.hidden = false;
    if (field) {
      const group = field.closest('details');
      if (group) group.open = true;
      notice.dataset.field = field.id;
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-errormessage', notice.id);
      field.focus();
    } else {
      console.error(error);
    }
  }

  function changed() {
    revision++;
    resetAdjustment();
    clearError();
    syncForm();
    resultBody.setAttribute('aria-busy', 'false');
    resultBody.dataset.stale = 'true';
    setStatus('待计算');
    recalculate.hidden = resultBody.hidden;
  }

  function scopeText(scope) {
    return t({ 1: '周额度', 2: '5 小时额度', 3: '周额度和 5 小时额度' }[scope] ?? '');
  }

  const cardName = number => t('第 {number} 张重置卡', { number });
  const tierName = tier => tiers[tier].name;
  const tierPercent = (from, to) => from && to && from !== to ? tiers[to].weeklyWeight * 100 / tiers[from].weeklyWeight : '';
  const tierChangeLabel = ({ from, to }) => t('更换套餐 · {from} → {to}', { from: tierName(from), to: tierName(to) });
  const renewalLabel = kind => t(kind === 'restart' ? '转免费后重新订阅' : '连续续订');
  const gainHundredths = gain => Math.sign(gain) * Math.round(Math.abs(gain) * 100);

  function signedQuota(gain) {
    const sign = gain > EPSILON ? '+' : gain < -EPSILON ? '−' : '';
    return sign + quotaPercent(sign ? Math.abs(gain) : 0);
  }

  function cardGainLabel(gain, restored) {
    const labels = [];
    if (restored?.long > EPSILON) labels.push(t('当场恢复周额度 {value}', { value: signedQuota(restored.long) }));
    if (restored?.short > EPSILON) labels.push(t('当场恢复 5 小时额度 {value}', { value: signedQuota(restored.short) }));
    labels.push(t('全程净增 {value}', { value: signedQuota(gain) }));
    return labels.join(' · ');
  }

  function actionsFor(result) {
    const totalGain = result.total - result.baseline;
    let cumulativeGain = 0;
    let displayedHundredths = 0;
    const actions = result.cards.map((card, index) => {
      // Round the cumulative gain so the displayed differences still add up.
      cumulativeGain += card.gain;
      const rounded = gainHundredths(index === result.cards.length - 1 ? totalGain : cumulativeGain);
      const gain = cardGainLabel((rounded - displayedHundredths) / 100, card.restored);
      displayedHundredths = rounded;
      return {
        key: card.number, at: card.at, title: t('使用第 {number} 张重置卡', { number: card.number }),
        value: windowLabel(card.window),
        detail: card.window.start === card.window.end ? '' : t('示例时刻 {time}', { time: dateLabel(card.at) }),
        gain,
      };
    });
    const renewal = result.renewal;
    if (renewal?.kind === 'switch') {
      actions.unshift({ key: 'renewal', at: renewal.at, title: tierChangeLabel(renewal), value: dateLabel(renewal.at), fixed: true });
    } else if (renewal) {
      const restart = renewal.kind === 'restart';
      actions.push({ key: 'renewal', at: restart ? renewal.at : null, title: renewalLabel(renewal.kind),
        value: restart ? t('{time} 起', { time: dateLabel(renewal.at) }) : '',
        detail: t(restart ? '若已开启自动续订，先关闭。确认转为免费后再订阅。' : '额度与刷新时间沿用原周期。') });
    }
    return actions.sort((left, right) => (left.at ?? Infinity) - (right.at ?? Infinity));
  }

  function drawAdjustment() {
    for (const [request, isCurrent] of pendingRequests) if (!isCurrent()) request.abort();
    const moveStatus = get('chart-move-status');
    let moveMessage = cardMove ? t(cardMove.message, { number: cardMove.number,
      time: cardMove.at == null ? '' : dateLabel(cardMove.at) }) : '';
    if (cardMove?.quotaChange) {
      const { before, after } = cardMove.quotaChange;
      moveMessage += ' ' + t('预计总额度：{before} → {after}', { before: quotaPercent(before), after: quotaPercent(after) });
    }
    if (cardMove?.linked?.length) {
      const changes = cardMove.linked.map(({ number, at, kind }) =>
        (number ? t('第 {number} 张', { number }) : renewalLabel(kind)) + ' ' + dateLabel(at));
      moveMessage += ' ' + t('同步调整：{changes}', { changes: changes.join(t('、')) });
    }
    moveStatus.hidden = !moveMessage;
    if (moveStatus.textContent !== moveMessage) moveStatus.textContent = moveMessage;
    restorePlan.hidden = !originalPlan || lastPlan.result === originalPlan;
    chartRestore.disabled = restorePlan.hidden;
    let trigger;
    for (const button of ticketActions.querySelectorAll('.ticket-adjust')) {
      const choices = activeChoices?.get(button.dataset.action);
      const selected = button.dataset.action === String(adjustment?.action);
      const checking = selected && (choices?.[-1]?.pending || choices?.[1]?.pending);
      button.hidden = !checking && !canAdjust(choices?.[-1]) && !canAdjust(choices?.[1]);
      const open = !button.hidden && selected;
      button.setAttribute('aria-expanded', String(open));
      if (open) trigger = button;
    }
    adjustmentPanel.hidden = !trigger;
    if (!trigger) {
      if (adjustmentPanel.previousElementSibling !== ticketActions) ticketActions.after(adjustmentPanel);
      return;
    }
    const row = trigger.closest('li');
    if (adjustmentPanel.parentElement !== row) row.append(adjustmentPanel);

    const { pending, preview, message } = adjustment;
    const sides = (preview?.choices ?? activeChoices).get(trigger.dataset.action);
    for (const [direction, id] of [[-1, 'adjust-earlier'], [1, 'adjust-later']]) {
      const button = get(id);
      const choice = sides[direction];
      button.disabled = pending || !canAdjust(choice);
      const method = renewalLabel(direction < 0 ? 'continue' : 'restart');
      button.textContent = choice?.error ? t('重试 · {action}', { action: method }) : method;
    }
    get('adjust-preview').hidden = !preview;
    get('adjust-use').disabled = pending;
    const feedback = preview ? [t('可用额度仍为 {value}', { value: quotaPercent(preview.result.total) })] : [];
    const failure = sides[-1]?.error ?? sides[1]?.error;
    if (pending) feedback.push(t('正在载入备选方案…'));
    else if (message) feedback.push(t(message));
    else if (sides[-1]?.pending || sides[1]?.pending) feedback.push(t('正在检查其他时段…'));
    else if (failure) feedback.push(t(failure));
    text('adjust-message', feedback.join(' · '));
    if (!preview) return;

    const active = new Map(actionsFor(lastPlan.result).map(action => [action.key, action]));
    const changes = actionsFor(preview.result).filter(next => {
      const current = active.get(next.key);
      return current.at !== next.at || current.title !== next.title || current.value !== next.value || current.gain !== next.gain;
    });
    if (preview.result.end !== lastPlan.result.end) {
      changes.push({ title: t('订阅可用至'), value: dateLabel(preview.result.end) });
    }
    get('adjust-changes').replaceChildren(...changes.flatMap(({ title, value, gain, detail }) => {
      const name = document.createElement('dt');
      const time = document.createElement('dd');
      name.textContent = title;
      time.textContent = value || detail || '';
      if (gain) time.append(document.createElement('br'), gain);
      return [name, time];
    }));
  }

  function resetAdjustment() {
    originalPlan = null;
    activeChoices = null;
    adjustment = null;
    cardMove = null;
    allowLowerQuota.checked = false;
    cardWindowCache = new WeakMap();
    get('chart-drag-controls').hidden = true;
    drawAdjustment();
  }

  function prepareChoices(result, actions, choices, isCurrent, directions = [-1, 1]) {
    const jobs = [];
    const pending = { pending: true };
    for (const action of actions) {
      const key = String(action);
      if (!choices.has(key)) choices.set(key, {});
      const sides = choices.get(key);
      for (const direction of directions) {
        if (sides[direction] !== undefined) continue;
        sides[direction] = pending;
        jobs.push({ action, direction });
      }
    }
    if (!jobs.length) return;
    function finish(error) {
      const failure = error?.message ? { error: error.message } : failedChoice;
      for (const { action, direction } of jobs) {
        const sides = choices.get(String(action));
        if (sides[direction] === pending) sides[direction] = failure;
      }
      drawAdjustment();
    }
    requestPlan({ operation: 'choices', plan: result.planToken, jobs }, isCurrent, finish, error => {
      console.error(error);
      finish(error);
    }, ({ action, direction, choice, error }) => {
      const sides = choices.get(String(action));
      if (sides?.[direction] !== pending) return;
      if (error) sides[direction] = error.message ? { error: error.message } : failedChoice;
      else if (typeof choice === 'string') sides[direction] = { candidate: choice };
      else sides[direction] = choice === null ? null : failedChoice;
      drawAdjustment();
    });
  }

  function prepareActiveChoices(result, choices = new Map()) {
    activeChoices = choices;
    if (result.renewal && result.renewal.kind !== 'switch') {
      prepareChoices(result, ['renewal'], choices, () => activeChoices === choices);
    }
  }

  function toggleAdjustment(action) {
    const choices = activeChoices?.get(String(action));
    if (adjustment?.action !== action && !canAdjust(choices?.[-1]) && !canAdjust(choices?.[1])) return;
    cardMove = null;
    adjustment = adjustment?.action === action ? null : { action, preview: null, pending: false };
    drawAdjustment();
  }

  function closeAdjustment() {
    const trigger = ticketActions.querySelector('.ticket-adjust[aria-expanded="true"]');
    adjustment = null;
    drawAdjustment();
    trigger?.focus();
  }

  function getCardWindows(result, number) {
    return cardWindowCache.get(result)?.get(number)?.windows ?? null;
  }

  function loadCardWindows(result, number) {
    if (!originalPlan || !result.planToken || lastPlan?.result !== result || resultBody.hasAttribute('data-stale')) {
      return Promise.resolve(null);
    }
    let cache = cardWindowCache.get(result);
    if (!cache) {
      cache = new Map();
      cardWindowCache.set(result, cache);
    }
    if (cache.has(number)) return cache.get(number).ready;
    const entry = {};
    cache.set(number, entry);
    const notice = { number, message: '正在查找第 {number} 张卡的所有可用时段…' };
    if (!cardMove?.pending && cardMove?.at == null) cardMove = notice;
    drawAdjustment();
    const current = () => !!originalPlan && lastPlan?.result === result && cardWindowCache.get(result) === cache
      && !resultBody.hasAttribute('data-stale');
    entry.ready = requestPlan({ operation: 'windows', plan: result.planToken, action: number,
      allowQuotaChange: allowLowerQuota.checked }, current, windows => {
      entry.windows = windows;
      if (cardMove === notice) cardMove = null;
      refreshChartWindows(result, number);
      drawAdjustment();
    }, error => {
      notice.message = error.message;
      drawAdjustment();
    }).then(() => {
      if (!entry.windows) cache.delete(number);
      return entry.windows ?? null;
    });
    return entry.ready;
  }

  async function requestCardMove(result, number, requested, { collapseRanges = false } = {}) {
    if (!originalPlan || lastPlan?.result !== result || !result.planToken || resultBody.hasAttribute('data-stale')) return;
    const allowQuotaChange = allowLowerQuota.checked;
    const move = { number, message: '正在重新计算用卡方案…', pending: true };
    cardMove = move;
    adjustment = null;
    drawAdjustment();
    const windows = await loadCardWindows(result, number);
    if (cardMove !== move || lastPlan?.result !== result) return;
    if (!windows?.length) {
      move.pending = false;
      move.message = '未能取得可用时段，请重试。';
      drawAdjustment();
      return;
    }
    const at = nearestCardMinute(windows, requested);
    if (result.cards.find(card => card.number === number).at === at) {
      move.pending = false;
      move.message = '当前时刻已是最近的可用时刻。';
      drawAdjustment();
      return;
    }
    requestPlan({ operation: 'move', plan: result.planToken, action: number, at, allowQuotaChange },
      () => cardMove === move && lastPlan?.result === result, next => {
        move.pending = false;
        if (!next) {
          move.message = '未能应用该时刻，请重试。';
          drawAdjustment();
          return;
        }
        move.at = next.cards.find(card => card.number === number).at;
        move.message = move.at === requested ? '第 {number} 张已移至 {time}。' : '已调整至最近的可用时刻 {time}。';
        if (Math.abs(next.total - result.total) > EPSILON) {
          move.quotaChange = { before: result.total, after: next.total };
        }
        move.linked = next.cards.filter(card => card.number !== number &&
          card.at !== result.cards.find(previous => previous.number === card.number)?.at);
        if (next.renewal && (next.renewal.at !== result.renewal?.at || next.renewal.kind !== result.renewal?.kind)) {
          move.linked.push(next.renewal);
        }
        // Equal-quota moves use the same input, card set and permitted renewal options.
        if (!allowQuotaChange) {
          const cache = cardWindowCache.get(result);
          cardWindowCache.set(next, new Map([...cache].filter(([, entry]) => entry.windows)));
        }
        const restoreFocus = document.activeElement?.dataset.card === String(number);
        prepareActiveChoices(next);
        showPlan(next, lastPlan.input);
        if (restoreFocus) {
          restoringCollapsedCardFocus = collapseRanges;
          planChart.querySelector(`[data-card="${number}"]`)?.focus({ preventScroll: true });
          restoringCollapsedCardFocus = false;
        }
      }, error => {
        move.pending = false;
        move.message = error.message;
        drawAdjustment();
      });
  }

  function findAdjustment(direction) {
    const edit = adjustment;
    if (!edit || edit.pending) return;
    const { result } = lastPlan;
    const key = String(edit.action);
    const base = edit.preview?.result ?? result;
    const choices = edit.preview?.choices ?? activeChoices;
    const sides = choices.get(key);
    const choice = sides?.[direction];
    if (!canAdjust(choice)) return;
    const navigation = get(direction < 0 ? 'adjust-earlier' : 'adjust-later');
    const restoreFocus = document.activeElement === navigation;
    edit.message = '';

    if (choice.error) {
      sides[direction] = undefined;
      prepareChoices(base, [edit.action], choices,
        () => activeChoices === choices || adjustment?.preview?.choices === choices, [direction]);
      drawAdjustment();
      return;
    }

    function showAlternate(alternate) {
      edit.pending = false;
      if (alternate === result) {
        edit.preview = null;
      } else {
        // The plan we just came from is already a verified choice in the reverse direction.
        const nextChoices = new Map([[key, { [-direction]: { result: base } }]]);
        const preview = { result: alternate, choices: nextChoices };
        edit.preview = preview;
        prepareChoices(alternate, [edit.action], nextChoices, () => activeChoices === nextChoices || adjustment?.preview === preview);
      }
      drawAdjustment();
      if (restoreFocus && (document.activeElement === document.body || document.activeElement === navigation)) {
        const target = navigation.disabled ? adjustmentPanel.querySelector('button:not(:disabled)') : navigation;
        target?.focus({ preventScroll: true });
      }
    }
    if (choice.result) {
      showAlternate(choice.result);
      return;
    }
    edit.pending = true;
    drawAdjustment();
    requestPlan({ operation: 'describe', plan: base.planToken, candidate: choice.candidate },
      () => adjustment === edit, showAlternate, error => {
        edit.pending = false;
        edit.message = error.message;
        drawAdjustment();
        console.error(error);
      });
  }

  function resetRemainingLabel({ before }) {
    const remaining = before?.weeklyRemaining;
    if (remaining == null) return '';
    return remaining <= EPSILON ? t('预计可用完周额度')
      : t('预计剩余周额度 {value}', { value: quotaPercent(remaining) });
  }

  function resetUsageLabel({ before }) {
    return before ? t('重置前预计用量 {value}', { value: quotaPercent(before.used) }) : '';
  }

  function renderPlanTimeline(result, input, actions) {
    const hours = get('plan-steps-hours');
    hours.hidden = input.mode !== 'healthy';
    if (!hours.hidden) {
      const [open, close] = input.hours;
      const clock = minutes => [Math.floor(minutes / 60), minutes % 60]
        .map(value => String(value).padStart(2, '0')).join(':');
      hours.textContent = t(close < open ? '每天 {from}–次日 {to}' : '每天 {from}–{to}', {
        from: clock(open), to: clock(close),
      });
    }
    const steps = [];
    let index = 0;
    let phaseStart = result.start;
    function usageUntil(at) {
      const windows = result.usageWindows;
      let total = 0;
      while (index < windows.length && windows[index].start < at) total += windows[index++].amount;
      if (total > EPSILON) steps.push({ phase: true, title: windowLabel({ start: phaseStart, end: at }),
        value: t('阶段用量 {value}', { value: quotaPercent(total) }) });
      phaseStart = at;
    }
    const byKey = new Map(actions.map(action => [action.key, action]));
    for (const event of result.events) {
      const { at, type, scope } = event;
      if (type === 'announced') {
        usageUntil(at);
        steps.push({ key: 'announced', title: t('公告自动重置'), value: dateLabel(at),
          detail: [scopeText(scope), resetRemainingLabel(event)].filter(Boolean).join(' · ') });
        continue;
      }
      const action = byKey.get(type === 'card' ? event.number : type === 'tier-change' ? 'renewal' : type);
      if (!action) continue;
      usageUntil(at);
      steps.push(action);
    }
    usageUntil(result.end);

    const template = get('plan-step-template');
    get('plan-steps-list').replaceChildren(...steps.map(({ key, title, value, detail, gain, phase }) => {
      const row = template.content.firstElementChild.cloneNode(true);
      row.className = phase ? 'plan-phase' : 'plan-node ' + (typeof key === 'number' ? 'card' : key);
      row.querySelector('strong').textContent = title;
      const valueLabel = row.querySelector('.step-value');
      valueLabel.textContent = value;
      valueLabel.hidden = !value;
      const note = row.querySelector('.step-detail');
      note.textContent = detail || gain || '';
      if (detail && gain) note.append(document.createElement('br'), gain);
      note.hidden = !note.textContent;
      return row;
    }));
  }

  function renderPlanRows(events, usageWindows) {
    const rows = new Map(usageWindows.map(period => [period.start, { period, events: [] }]));
    for (const event of events) {
      if (!rows.has(event.at)) rows.set(event.at, { events: [] });
      rows.get(event.at).events.push(event);
    }
    const body = document.createDocumentFragment();
    for (const [at, { period, events: labels }] of [...rows].sort(([left], [right]) => left - right)) {
      const row = document.createElement('tr');
      const when = document.createElement('th');
      when.scope = 'row';
      when.textContent = windowLabel(period ?? { start: at, end: at });
      if (labels.length) {
        const milestones = document.createElement('div');
        milestones.className = 'plan-milestones';
        for (const event of labels) {
          const label = document.createElement('span');
          label.className = 'timeline-name ' + event.type;
          label.textContent = event.title;
          milestones.append(label);
        }
        when.append(milestones);
      }
      row.append(when);
      row.insertCell().textContent = period ? quotaPercent(period.amount) : '';
      body.append(row);
    }
    get('plan-rows').replaceChildren(body);
  }

  function fitChartTicks() {
    const axis = get('plan-chart-axis');
    const width = axis.clientWidth;
    if (!width || axis.childElementCount < 3) return;
    const ticks = [...axis.children];
    const gap = 5;
    let right = ticks[0].offsetWidth + gap;
    const limit = width - ticks.at(-1).offsetWidth - gap;
    // Keep hidden labels measurable and finish all layout reads before writing.
    const middle = ticks.slice(1, -1);
    const widths = middle.map(tick => tick.offsetWidth);
    middle.forEach((tick, index) => {
      const center = Number(tick.dataset.position) * width / 100;
      const half = widths[index] / 2;
      const hidden = center - half < right || center + half > limit;
      tick.style.visibility = hidden ? 'hidden' : '';
      if (!hidden) right = center + half + gap;
    });
  }

  function placeChartTooltip(anchorElement = chartTipAnchor) {
    if (!chartTipAnchor) return;
    const anchor = anchorElement.getBoundingClientRect();
    const chart = planChart.getBoundingClientRect();
    const viewport = (chartDialog.open ? chartDialog : resultsPanel).getBoundingClientRect();
    const gap = 7;
    const margin = 6;
    const center = (anchor.left + anchor.right) / 2 - chart.left - planChart.clientLeft;
    const left = Math.max(margin, Math.min(center - chartTooltip.offsetWidth / 2,
      planChart.clientWidth - chartTooltip.offsetWidth - margin));
    const above = anchor.top - Math.max(viewport.top, 0);
    const below = Math.min(viewport.bottom, window.innerHeight) - anchor.bottom;
    const showAbove = above >= chartTooltip.offsetHeight + gap || above > below;
    const top = (showAbove ? anchor.top - chartTooltip.offsetHeight - gap : anchor.bottom + gap)
      - chart.top - planChart.clientTop;
    chartTooltip.style.left = left + 'px';
    chartTooltip.style.top = top + 'px';
  }

  function hideChartTooltip() {
    clearTimeout(chartTipTimer);
    chartTipAnchor?.removeAttribute('aria-describedby');
    chartTipAnchor = null;
    chartTooltip.hidden = true;
  }

  function releaseChartTooltip(mark) {
    if (mark !== chartTipAnchor || mark.matches(':focus-visible')) return;
    clearTimeout(chartTipTimer);
    chartTipTimer = setTimeout(hideChartTooltip, 160);
  }

  function attachChartTooltip(mark, title, time, quota = '') {
    mark.setAttribute('aria-label', title);
    function show(displayTime = time, displayQuota = quota, anchor = mark) {
      clearTimeout(chartTipTimer);
      chartTipAnchor?.removeAttribute('aria-describedby');
      chartTipAnchor = mark;
      text('plan-chart-tooltip-title', title);
      text('plan-chart-tooltip-time', displayTime);
      const quotaLine = get('plan-chart-tooltip-quota');
      quotaLine.textContent = displayQuota;
      quotaLine.hidden = !displayQuota;
      chartTooltip.hidden = false;
      mark.setAttribute('aria-describedby', chartTooltip.id);
      placeChartTooltip(anchor);
    }
    mark.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch') show();
    });
    mark.addEventListener('pointerleave', event => {
      if (event.pointerType !== 'touch') releaseChartTooltip(mark);
    });
    mark.addEventListener('focus', () => show());
    mark.addEventListener('blur', () => {
      if (!mark.matches(':hover')) releaseChartTooltip(mark);
    });
    mark.addEventListener('click', () => show());
    return show;
  }

  // Ranges use inclusive epoch minutes and arrive sorted from the planner.
  function nearestCardMinute(ranges, at, direction = 0) {
    if (!ranges?.length) return at;
    let previous = ranges[0].start;
    for (const range of ranges) {
      if (at < range.start) {
        if (direction > 0) return range.start;
        if (direction < 0) return previous;
        return at - previous <= range.start - at ? previous : range.start;
      }
      if (at <= range.end) return at;
      previous = range.end;
    }
    return previous;
  }

  function attachCardDrag(mark, track, result, action, chart, showTooltip) {
    mark.dataset.card = action.key;
    mark.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight');
    mark.setAttribute('aria-describedby', 'chart-move-hint');
    const isCurrent = () => originalPlan && lastPlan?.result === result && !resultBody.hasAttribute('data-stale');
    let drag;
    let suppressClick = false;

    function select() {
      if (!isCurrent()) return;
      chart.select(action.key);
      loadCardWindows(result, action.key);
    }
    mark.addEventListener('focus', () => {
      if (!restoringCollapsedCardFocus) select();
    });
    mark.addEventListener('pointerenter', event => {
      if (isCurrent() && event.pointerType !== 'touch') loadCardWindows(result, action.key);
    });
    track.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || drag || !isCurrent()) return;
      const fromMark = mark.contains(event.target);
      const fromRange = event.target.closest('.plan-card-range');
      if (!fromMark && !fromRange) return;
      event.preventDefault();
      if (cardMove) {
        cardMove = null;
        drawAdjustment();
      }
      select();
      mark.focus({ preventScroll: true });
      suppressClick = false;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, clientX: event.clientX,
        fromRange: fromRange && { start: Number(fromRange.dataset.start), end: Number(fromRange.dataset.end) },
        moved: false, at: action.at };
      // Capture on the track so loading additional ranges never detaches the pointer's owner.
      track.setPointerCapture(event.pointerId);
    });

    function previewAt(clientX) {
      const bounds = track.getBoundingClientRect();
      const percent = (clientX - bounds.left) * 100 / bounds.width;
      let target = chart.scale.minuteAt(percent);
      if (!drag.moved && drag.fromRange) target = Math.min(Math.max(drag.fromRange.start, target), drag.fromRange.end);
      const ranges = getCardWindows(result, action.key);
      drag.at = ranges?.length ? nearestCardMinute(ranges, target) : target;
      const point = track.querySelector('.plan-card-time');
      point.style.left = chart.scale.position(drag.at) + '%';
      showTooltip(dateLabel(drag.at), '', point);
    }
    function move(event) {
      if (event.pointerId !== drag?.id) return;
      drag.clientX = event.clientX;
      if (!drag.moved) {
        const dx = Math.abs(event.clientX - drag.x);
        if (dx < 4 || dx < Math.abs(event.clientY - drag.y)) return;
        drag.moved = true;
        track.classList.add('dragging');
      }
      previewAt(event.clientX);
    }
    function finish(commit) {
      if (!drag) return;
      const { id, at, moved, fromRange } = drag;
      drag = null;
      if (track.hasPointerCapture(id)) track.releasePointerCapture(id);
      track.classList.remove('dragging');
      if (!moved && !fromRange) {
        if (commit) showTooltip();
        return;
      }
      suppressClick = true;
      track.querySelector('.plan-card-time').style.left = chart.scale.position(action.at) + '%';
      hideChartTooltip();
      if (commit && isCurrent()) {
        chart.select(null);
        if (at !== action.at) requestCardMove(result, action.key, at, { collapseRanges: true });
      }
    }
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', event => {
      if (event.pointerId !== drag?.id) return;
      move(event);
      if (drag.fromRange && !drag.moved) previewAt(event.clientX);
      finish(true);
    });
    for (const type of ['pointercancel', 'lostpointercapture']) {
      track.addEventListener(type, event => {
        if (event.pointerId === drag?.id) finish(false);
      });
    }
    track.addEventListener('click', event => {
      if (suppressClick && event.detail) event.stopImmediatePropagation();
      suppressClick = false;
      const range = event.target.closest('.plan-card-range');
      if (range && !event.detail && isCurrent()) {
        const at = Math.round((Number(range.dataset.start) + Number(range.dataset.end)) / 2);
        mark.focus({ preventScroll: true });
        if (at !== action.at) requestCardMove(result, action.key, at);
      }
    }, true);
    track.addEventListener('keydown', async event => {
      if (event.key === 'Escape' && drag) {
        event.preventDefault();
        finish(false);
      }
      if (drag || !isCurrent() || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      const ranges = getCardWindows(result, action.key) ?? await loadCardWindows(result, action.key);
      if (!ranges?.length || !isCurrent() || !track.contains(document.activeElement)) return;
      const at = nearestCardMinute(ranges, action.at + direction * 15, direction);
      if (at !== action.at) requestCardMove(result, action.key, at);
    });

    return () => { if (drag?.moved) previewAt(drag.clientX); };
  }

  let refreshChartWindows = () => {};
  function renderPlanChart(result, actions, announcements, selected) {
    const { cards, renewal } = result;
    const actionDetails = new Map(actions.map(action => [action.key, action]));
    const periods = cards.map(({ number, window }) => ({
      key: number, label: t('第 {number} 张', { number }), kind: 'card', start: window.start,
      end: Math.min(window.end + 1, result.end),
    }));
    if (renewal && renewal.kind !== 'continue') {
      const label = t(renewal.kind === 'switch' ? '更换套餐' : '续订');
      periods.unshift({ key: 'renewal', label, kind: 'renewal', start: renewal.at, end: renewal.at });
    }
    for (const { at } of announcements) {
      const applied = result.events.find(event => event.type === 'announced' && event.at === at);
      let quota = t('未计入本次推演');
      if (applied) quota = [resetUsageLabel(applied), resetRemainingLabel(applied), scopeText(applied.scope)].filter(Boolean).join(' · ');
      else if (at < result.start) quota = t('早于推演起点，未计入额度');
      else if (at >= result.end) quota = t('已到推演截止时间，未计入额度');
      periods.push({ label: t('公告自动重置'), kind: 'announced', start: at, end: at,
        time: dateLabel(at), quota });
    }
    periods.sort((left, right) => left.start - right.start);
    get('plan-detail').hidden = !periods.length;
    if (!periods.length) return;

    const chart = { scale: null, select(number) {
      if (selected !== number) {
        selected = number;
        layout();
      }
    } };
    const rows = periods.map(period => {
      const label = document.createElement('span');
      label.textContent = period.label;
      const track = document.createElement('div');
      track.className = 'plan-chart-track';
      const mark = document.createElement('button');
      mark.type = 'button';
      mark.className = 'plan-chart-mark ' + (period.start === period.end ? 'plan-chart-point ' : 'plan-chart-bar ') + period.kind;
      const action = actionDetails.get(period.key);
      track.append(mark);
      const time = period.kind === 'card' ? [t('当前方案时段 · {window}', { window: action.value }), action.detail].filter(Boolean).join(' · ')
        : action?.value ?? period.time;
      const showTooltip = attachChartTooltip(mark, action?.title ?? period.label, time, action?.gain ?? period.quota);
      const row = { period, label, track, mark };
      if (period.kind === 'card') {
        row.options = document.createElement('div');
        row.options.className = 'plan-card-options';
        track.append(row.options);
        row.point = document.createElement('span');
        row.point.className = 'plan-card-time';
        row.point.setAttribute('aria-hidden', 'true');
        track.append(row.point);
        if (originalPlan && result.planToken) row.syncDrag = attachCardDrag(mark, track, result, action, chart, showTooltip);
      }
      return row;
    });
    get('plan-chart-labels').replaceChildren(...rows.map(row => row.label));
    get('plan-chart-tracks').replaceChildren(...rows.map(row => row.track));

    function layout() {
      const ranges = selected == null ? [] : getCardWindows(result, selected) ?? [];
      const intervals = [...periods, ...ranges.map(({ start, end }) => ({ start, end: end + 1 }))]
        .sort((left, right) => left.start - right.start);
      chart.scale = window.ResetwiseChartScale(intervals);
      const { position } = chart.scale;
      for (const { period, label, mark, options, point, syncDrag } of rows) {
        const from = position(period.start);
        mark.style.setProperty('--chart-at', from + '%');
        mark.style.setProperty('--chart-width', position(period.end) - from + '%');
        if (!point) continue;
        point.style.left = position(actionDetails.get(period.key).at) + '%';
        label.classList.toggle('selected-card', period.key === selected);
        options.replaceChildren();
        if (period.key === selected) {
          for (const range of ranges) {
            const band = document.createElement('button');
            band.type = 'button';
            band.className = 'plan-card-range';
            band.dataset.start = range.start;
            band.dataset.end = range.end;
            const left = position(range.start);
            band.style.left = left + '%';
            band.style.width = Math.max(0, position(range.end + 1) - left) + '%';
            const title = t(allowLowerQuota.checked ? '可用卡时段 · {window}' : '等额度时段 · {window}', { window: windowLabel(range) });
            attachChartTooltip(band, actionDetails.get(period.key).title, title);
            band.setAttribute('aria-label', actionDetails.get(period.key).title + ' · ' + title);
            options.append(band);
          }
          syncDrag?.();
        }
      }
      drawChartAxis(intervals, chart.scale);
    }
    text('chart-move-hint', t(allowLowerQuota.checked
      ? '拖动卡片后，按新时刻重新计算总额度'
      : '选中卡片可查看总额度不变的时段'));
    allowLowerQuota.onchange = () => {
      // In-flight windows and drops belong to the previous drag mode.
      cardWindowCache = new WeakMap();
      cardMove = null;
      hideChartTooltip();
      drawAdjustment();
      renderPlanChart(result, actions, announcements, selected);
      if (selected != null) loadCardWindows(result, selected);
    };
    refreshChartWindows = (source, number) => {
      if (source === result && selected === number && originalPlan && lastPlan?.result === result) layout();
    };
    layout();
  }

  function drawChartAxis(periods, { start, end, position }) {
    const sameDay = dateAt(start).toDateString() === dateAt(end).toDateString();
    const labelAt = at => start === end ? dateLabel(at) : (sameDay ? clockFormat : dayFormat).format(dateAt(at));
    const seen = new Set([labelAt(start), labelAt(end)]);
    const anchors = new Set(periods.flatMap(period => [period.start, period.end]));
    const ticks = [start];
    for (const at of [...anchors].sort((left, right) => left - right)) {
      if (at <= start || at >= end) continue;
      const label = labelAt(at);
      if (!seen.has(label)) {
        seen.add(label);
        ticks.push(at);
      }
    }
    if (end !== start) ticks.push(end);
    get('plan-chart-axis').replaceChildren(...ticks.map(at => {
      const tick = document.createElement('span');
      const offset = position(at);
      tick.className = 'plan-chart-tick';
      tick.dataset.position = offset;
      tick.style.setProperty('--chart-at', offset + '%');
      tick.textContent = labelAt(at);
      tick.title = dateLabel(at);
      return tick;
    }));
    fitChartTicks();
  }

  function renderUsageDetails(result, input) {
    const events = [{ at: result.start, type: 'start', title: t('推演开始') }];
    if (input.long.start !== null && result.start < result.accessEnd) {
      events.push({ at: input.long.start, type: 'start', title: t('本轮周额度开始') });
    }
    for (const event of result.events) {
      if (event.type === 'renewal' && event.kind === 'continue') continue;
      const title = event.type === 'tier-change' ? tierChangeLabel(event)
        : t({ cycle: '{quota}刷新', announced: '公告重置 · {quota}', card: '使用第 {number} 张重置卡重置额度',
        lapse: '转为免费', renewal: '重新订阅 · 额度重置' }[event.type], {
        quota: scopeText(event.scope), number: event.number,
      });
      events.push({ ...event, type: event.type === 'cycle' && event.scope === 2 ? 'short' : event.type, title });
    }
    input.cards.forEach(({ until: at }, index) => {
      events.push({ at, type: 'card-expiry', title: t('第 {number} 张重置卡到期', { number: index + 1 }) });
    });
    const hasGrace = input.subscription.end < result.accessEnd
      && (result.renewal?.kind !== 'switch' || result.renewal.at > input.subscription.end)
      && (result.renewal?.kind !== 'continue' || result.renewal.grace);
    if (hasGrace) {
      events.push({ at: input.subscription.end, type: 'grace', title: t('订阅到期 · 开始宽限期') });
    }
    events.push({ at: result.end, type: 'end', title: t('订阅可用期结束') });

    renderPlanRows(events, result.usageWindows);
  }

  function renderPlanDetail(result, input, actions) {
    hideChartTooltip();
    const expired = result.start >= result.end;
    get('chart-drag-controls').hidden = !result.cards.length || !originalPlan || !result.planToken;
    get('plan-detail').hidden = expired;
    get('plan-breakdown').hidden = expired;
    if (expired) return;

    const exampleNote = get('usage-scenario');
    exampleNote.hidden = result.cards.length < 2;
    exampleNote.textContent = t('每张卡的时段以其他操作按示例时刻为准。');
    renderPlanChart(result, actions, result.effectiveResets ?? input.resets);
    renderPlanTimeline(result, input, actions.filter(action => action.at !== null));
    if (usageDetails.open) renderUsageDetails(result, input);
  }

  function drawPlan(result, input) {
    const actions = actionsFor(result);
    const expired = result.start >= result.end;
    const hasCards = input.cards.length > 0;
    const nextReset = !hasCards && result.events.find(event => event.type === 'announced' && event.before?.weeklyRemaining != null);
    get('reset-outlook').hidden = !nextReset;
    const resetStatus = nextReset ? resetRemainingLabel(nextReset) : '';
    if (nextReset) {
      text('reset-outlook-time', t('预计 {time}', { time: dateLabel(nextReset.at) }));
      text('reset-outlook-status', resetStatus);
      text('reset-outlook-usage', resetUsageLabel(nextReset));
    }
    const cardCount = hasCards ? t('安排 {used} / {total} 张', {
      used: result.cards.length, total: input.cards.length,
    }) : '';
    const recommendation = expired ? t('订阅已到期') : cardCount;
    text('ticket-title-label', t(hasCards ? '重置卡方案' : '订阅安排'));
    text('recommendation', recommendation);
    get('recommendation').hidden = !recommendation;
    const unused = result.unusedCards.map(cardName).join(t('、'));
    text('recommendation-detail', t('未安排 {cards}', { cards: unused }));
    get('recommendation-detail').hidden = !unused;
    ticketActions.hidden = !actions.length;
    ticketActions.replaceChildren(...actions.map(action => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      const value = document.createElement('strong');
      const timing = document.createElement('div');
      timing.className = 'ticket-action-time';
      if (action.key === 'renewal') row.className = 'renewal';
      label.textContent = action.title;
      if (action.gain) {
        const gain = document.createElement('span');
        gain.className = 'ticket-card-gain';
        gain.textContent = action.gain;
        gain.title = t('当场恢复按示例时刻计算。全程净增计入自然刷新变化。');
        label.append(gain);
      }
      value.textContent = action.value;
      value.hidden = !action.value;
      timing.append(value);
      if (action.key === 'renewal' && !action.fixed) {
        const adjust = document.createElement('button');
        adjust.type = 'button';
        adjust.className = 'ticket-adjust';
        adjust.dataset.action = action.key;
        adjust.textContent = t('更换续订方式');
        adjust.setAttribute('aria-controls', adjustmentPanel.id);
        adjust.addEventListener('click', () => toggleAdjustment(action.key));
        timing.append(adjust);
      }
      row.append(label, timing);
      return row;
    }));
    const gain = gainHundredths(result.total - result.baseline) / 100;
    const gainLabel = gain > EPSILON ? '+' + quotaPercent(gain) : '';
    get('gain-metric').hidden = gain <= EPSILON;
    get('shortcut-gain').hidden = gain <= EPSILON;
    text('gain', gainLabel);
    text('access-end', dateLabel(result.end));
    get('comparison').hidden = expired;
    text('quota-basis', result.renewal?.kind === 'switch'
      ? t('{tier} 一轮周额度 = 100%', { tier: tierName(result.renewal.from) }) : t('一轮周额度 = 100%'));
    text('baseline', quotaPercent(result.baseline));
    get('plan-row').hidden = !result.cards.length;
    const totalLabel = quotaPercent(result.total);
    text('plan-total', totalLabel);
    text('plan-value', totalLabel);
    text('shortcut-total', expired ? '' : totalLabel);
    const max = Math.max(1, result.total, result.baseline);
    get('baseline-bar').style.width = result.baseline / max * 100 + '%';
    get('plan-bar').style.width = result.total / max * 100 + '%';
    renderPlanDetail(result, input, actions);
    text('shortcut-time', resetStatus || recommendation);
    text('shortcut-gain', gainLabel);
    drawAdjustment();
  }

  function showPlan(result, input, pending = false) {
    lastPlan = { result, input };
    drawPlan(result, input);
    if (pending) setStatus('初步方案 · 继续比较中');
    else if (result !== originalPlan) setStatus('已采用调整方案', '预计可用额度');
    else setStatus(example ? '示例' : '已计算', result.start >= result.end ? '使用方案' : '预计可用额度');
    resultBody.hidden = false;
    planShortcut.hidden = false;
    resultBody.removeAttribute('data-stale');
    resultBody.setAttribute('aria-busy', String(pending));
  }

  function serviceError(problem) {
    return Object.assign(new Error(problem?.message ?? SERVICE_ERROR), { field: problem?.field, service: true });
  }

  async function requestPlan(body, isCurrent, done, failed, progress) {
    if (!isCurrent()) return;
    const request = new AbortController();
    pendingRequests.set(request, isCurrent);
    let reader;
    try {
      const response = await fetch('/api/plan', { method: 'POST', signal: request.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw serviceError(await response.json());
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffered = '';
      while (isCurrent()) {
        const chunk = await reader.read();
        if (!isCurrent()) return;
        if (chunk.done) throw serviceError();
        buffered += decoder.decode(chunk.value, { stream: true });
        const lines = buffered.split('\n');
        buffered = lines.pop();
        for (const line of lines) {
          const { type, value } = JSON.parse(line);
          if (type === 'result') return done(value);
          if (type === 'error') throw serviceError(value);
          if (type === 'progress') progress?.(value);
        }
      }
    } catch (error) {
      if (isCurrent() && !request.signal.aborted) failed(error.service ? error : serviceError());
    } finally {
      pendingRequests.delete(request);
      await reader?.cancel().catch(() => {});
    }
  }

  async function calculate(showResults = false) {
    const current = ++revision;
    if (useCatalogDefaults && catalogLoad) {
      await catalogLoad;
      if (current !== revision) return;
    }
    resetAdjustment();
    usageDetails.open = false;
    clearError();
    syncForm();
    let input;
    try {
      input = formInput();
    } catch (error) {
      showError(error);
      return;
    }
    setStatus('正在计算');
    recalculate.hidden = true;
    resultBody.setAttribute('aria-busy', 'true');
    resultBody.dataset.stale = 'true';
    requestPlan({ operation: 'plan', input }, () => current === revision, result => {
      originalPlan = result;
      prepareActiveChoices(result);
      showPlan(result, input);
      if (showResults && (matchMedia('(max-width: 700px)').matches || resultsPanel.getBoundingClientRect().top < 0)) {
        get('results-title').scrollIntoView({ block: 'start' });
        get('results-title').focus({ preventScroll: true });
      }
    }, showError, result => showPlan(result, input, true));
  }

  function resetInputs() {
    useCatalogDefaults = false;
    removedAnnouncements.clear();
    prefilledTimes.clear();
    prefilledZone = undefined;
    standardShortEnabled = undefined;
    switchShortEnabled = undefined;
    form.reset();
    announcements.replaceChildren();
    cardFields.replaceChildren();
    for (const group of form.querySelectorAll('details[open]')) group.open = false;
  }

  function loadExample() {
    resetInputs();
    useCatalogDefaults = true;
    const snapshot = Math.floor(Date.now() / MINUTE);
    const time = (days, hours = 0) => localValue(dateAt(snapshot + days * DAY + hours * 60));
    const defaults = {
      'long-left': 86,
      'short-left': 100,
      'long-end': time(6),
      'subscription-end': time(9, 8),
      snapshot: time(0),
    };
    for (const [id, value] of Object.entries(defaults)) get(id).value = value;
    for (const expiry of [time(0, 4), time(2), time(30)]) addCard(expiry);
    example = true;
    calculate();
  }

  function startFromBlank() {
    example = false;
    lastPlan = null;
    resetInputs();
    useCatalogDefaults = true;
    resultBody.hidden = true;
    planShortcut.hidden = true;
    changed();
    get('long-left').focus();
  }

  function loadPrefill() {
    const encoded = new URLSearchParams(location.hash.slice(1)).get('prefill');
    if (encoded === null) return false;
    history.replaceState(history.state, '', location.pathname + location.search);
    try {
      if (!encoded || encoded.length > 32_000) throw new Error();
      const bytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
      const input = JSON.parse(new TextDecoder().decode(bytes));
      const { subscription, tierChange, long, short, cards, resets, card, mode, hours, snapshot, timeZone } = input;
      if (!subscription || !long || !card || !Array.isArray(cards) || !Array.isArray(resets)
        || (mode !== 'extreme' && mode !== 'healthy') || !Array.isArray(hours) || hours.length !== 2) throw new Error();
      const zone = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
      resetInputs();
      prefilledZone = zone;
      const write = (id, value) => { get(id).value = value ?? ''; };
      const setTime = (field, at) => {
        if (at == null) return;
        if (!Number.isSafeInteger(at) || !Number.isFinite(dateAt(at).getTime())) throw new Error();
        field.value = localValue(dateAt(at));
        prefilledTimes.set(field.id, { value: field.value, at });
      };
      const clock = minutes => [Math.floor(minutes / 60), minutes % 60].map(part => String(part).padStart(2, '0')).join(':');
      form.elements.mode.value = mode;
      write('awake-start', clock(hours[0]));
      write('awake-end', clock(hours[1]));
      get('subscription-ios').checked = subscription.channel === 'ios';
      form.elements.renewal.value = tierChange ? 'switch' : subscription.renew === true ? 'renew' : 'no-renew';
      if (tierChange) {
        if (!Object.hasOwn(tiers, tierChange.from) || !Object.hasOwn(tiers, tierChange.to)) throw new Error();
        write('tier-from', tierChange.from);
        write('tier-to', tierChange.to);
        write('tier-weekly-percent', tierChange.weeklyPercent ?? tierPercent(tierChange.from, tierChange.to));
        if (tierChange.shortAmount != null) write('tier-short-amount', tierChange.shortAmount);
        setTime(get('tier-at'), tierChange.at);
      }
      continuousOnly.checked = subscription.allowLapse === false;
      if (subscription.channel === 'ios' && subscription.graceDays != null) write('grace-days', subscription.graceDays);
      write('renew-days', subscription.renewDays);
      write('billing-day', subscription.billingDay);
      write('long-left', long.remaining);
      get('short-enabled').checked = short != null;
      if (tierChange) standardShortEnabled = short != null;
      if (short) {
        write('short-amount', short.amount);
        write('short-left', short.remaining);
      }
      get('card-preserve').checked = card.restart === false;
      for (const [id, at] of [['subscription-end', subscription.end], ['snapshot', snapshot],
        ['long-start', long.start], ['long-end', long.end], ['short-end', short?.end]]) setTime(get(id), at);
      for (const { until } of cards) setTime(addCard(), until);
      for (const { at, announcementId } of resets) setTime(addAnnouncement(announcementId), at);
      useCatalogDefaults = input.resetMode === 'auto' || (input.resetMode == null && !resets.length);
      example = false;
      lastPlan = null;
      resultBody.hidden = true;
      planShortcut.hidden = true;
      changed();
      setStatus('已预填 · 待计算');
    } catch {
      startFromBlank();
      showError({ message: '预填链接无效。', service: true });
    }
    return true;
  }

  function applyLanguage(language) {
    copy.setLanguage(language);
    const locale = language === 'en' ? 'en-US' : 'zh-CN';
    const dateOptions = { month: language === 'en' ? 'short' : 'numeric', day: 'numeric' };
    const clockOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
    dayFormat = new Intl.DateTimeFormat(locale, dateOptions);
    fullDateFormat = new Intl.DateTimeFormat(locale, { ...dateOptions, year: 'numeric' });
    clockFormat = new Intl.DateTimeFormat(locale, clockOptions);
    offsetClockFormat = new Intl.DateTimeFormat(locale, { ...clockOptions, timeZoneName: 'shortOffset' });
    percentFormat = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
    copy.apply();
    get('reset-guide-link').href = language === 'en' ? '/codex-reset-cards.html' : '/zh/codex-reset-cards.html';
    get('language-label').textContent = language === 'en' ? '中文' : 'EN';
    languageButton.lang = language === 'en' ? 'zh-CN' : 'en';
    languageButton.setAttribute('aria-label', language === 'en' ? '切换至中文' : 'Switch to English');
    syncForm();
    renderBulletin();
    drawStatus();
    drawError();
    if (lastPlan) drawPlan(lastPlan.result, lastPlan.input);
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    calculate(true);
  });
  form.addEventListener('input', event => {
    const { id } = event.target;
    const editedAnnouncement = event.target.closest('.announcement');
    if (editedAnnouncement) delete editedAnnouncement.dataset.catalogDefault;
    if (id === 'tier-from' || id === 'tier-to') {
      const from = get('tier-from').value;
      get('tier-weekly-percent').value = tierPercent(from, get('tier-to').value);
      if (id === 'tier-from') get('short-enabled').checked = from === 'plus';
    }
    changed();
  });
  form.addEventListener('change', event => {
    if (event.target.name === 'mode' && !resultBody.hidden) calculate();
  });
  addReset.addEventListener('click', () => {
    const input = addAnnouncement();
    changed();
    input.focus();
  });
  get('add-card').addEventListener('click', () => {
    const input = addCard();
    changed();
    input.focus();
  });
  get('adjust-earlier').addEventListener('click', () => findAdjustment(-1));
  get('adjust-later').addEventListener('click', () => findAdjustment(1));
  get('adjust-close').addEventListener('click', closeAdjustment);
  usageDetails.addEventListener('toggle', () => {
    if (usageDetails.open && lastPlan) renderUsageDetails(lastPlan.result, lastPlan.input);
    else get('plan-rows').replaceChildren();
  });
  function layoutPlanChart() {
    fitChartTicks();
    placeChartTooltip();
  }
  chartExpand.addEventListener('click', () => {
    if (chartDialog.open) {
      chartDialog.close();
      return;
    }
    hideChartTooltip();
    chartDialog.append(get('plan-detail'));
    chartExpand.setAttribute('aria-expanded', 'true');
    chartDialog.showModal();
    chartExpand.focus({ preventScroll: true });
    layoutPlanChart();
  });
  chartDialog.addEventListener('close', () => {
    hideChartTooltip();
    chartDialog.before(get('plan-detail'));
    chartExpand.setAttribute('aria-expanded', 'false');
    chartExpand.focus();
    layoutPlanChart();
  });
  if (window.ResizeObserver) new ResizeObserver(layoutPlanChart).observe(get('plan-chart-axis'));
  else window.addEventListener('resize', layoutPlanChart);
  chartTooltip.addEventListener('pointerenter', () => clearTimeout(chartTipTimer));
  chartTooltip.addEventListener('pointerleave', () => {
    if (chartTipAnchor) releaseChartTooltip(chartTipAnchor);
  });
  document.addEventListener('pointerdown', event => {
    if (chartTipAnchor && !chartTipAnchor.contains(event.target) && !chartTooltip.contains(event.target)) hideChartTooltip();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && chartTipAnchor) hideChartTooltip();
  });
  adjustmentPanel.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeAdjustment();
  });
  get('adjust-use').addEventListener('click', () => {
    if (!adjustment?.preview || adjustment.pending) return;
    const { result, choices } = adjustment.preview;
    adjustment.preview = null;
    adjustment.message = '';
    prepareActiveChoices(result, choices);
    showPlan(result, lastPlan.input);
    adjustmentPanel.querySelector('button:not(:disabled)')?.focus();
  });
  function restoreOriginalPlan() {
    if (!originalPlan) return;
    cardMove = null;
    adjustment = null;
    prepareActiveChoices(originalPlan);
    showPlan(originalPlan, lastPlan.input);
    (chartDialog.open ? chartExpand : get('results-title')).focus({ preventScroll: true });
  }
  restorePlan.addEventListener('click', restoreOriginalPlan);
  chartRestore.addEventListener('click', restoreOriginalPlan);
  exampleButton.addEventListener('click', () => {
    if (example) startFromBlank();
    else loadExample();
  });
  languageButton.addEventListener('click', () => {
    const language = copy.getLanguage() === 'zh' ? 'en' : 'zh';
    applyLanguage(language);
    copy.rememberLanguage();
  });
  window.addEventListener('hashchange', loadPrefill);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && bulletinMinute !== Math.floor(Date.now() / MINUTE)) renderBulletin();
  });
  get('retry-bulletin').addEventListener('click', () => {
    if (lastPlan && useCatalogDefaults) changed();
    catalogLoad = loadBulletin();
  });
  applyLanguage(copy.getLanguage());
  catalogLoad = loadBulletin();
  if (!loadPrefill()) loadExample();
})();
