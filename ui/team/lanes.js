const TOOL_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
};

const STATUS_LABELS = {
  queued: '排队中',
  running: '运行中',
  done: '已完成',
  failed: '失败',
  reused: '已复用',
  stopped: '已停止',
};

const STATUS_ORDER = ['running', 'failed', 'queued', 'done', 'reused', 'stopped'];

function fallbackEsc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '';
  }
  if (seconds < 10 && !Number.isInteger(seconds)) {
    return `${seconds.toFixed(1)}秒`;
  }
  const total = Math.round(seconds);
  if (total < 60) {
    return `${total}秒`;
  }
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    const parts = [`${hours}小时`];
    if (mins > 0) parts.push(`${mins}分`);
    if (secs > 0) parts.push(`${secs}秒`);
    return parts.join('');
  }
  return secs > 0 ? `${mins}分${secs}秒` : `${mins}分`;
}

function compactText(text, maxLen) {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function summarizePaths(paths) {
  if (paths.length <= 3) {
    return paths.join('、');
  }
  return `${paths.slice(0, 2).join('、')} 等${paths.length}个路径`;
}

/**
 * Render compact accessible Chinese HTML for live parallel execution progress.
 *
 * @param {{
 *   category?: string,
 *   lanes?: Array<{
 *     tool?: 'claude'|'codex'|'agy'|string,
 *     paths?: string[],
 *     status?: 'queued'|'running'|'done'|'failed'|'reused'|'stopped'|string,
 *     message?: string,
 *     seconds?: number
 *   }>,
 *   commands?: string[]
 * } | null | undefined} run
 * @param {(text: string) => string} [esc]
 * @returns {string}
 */
export function laneEvidence(run, esc) {
  if (!run || typeof run !== 'object') {
    return '';
  }

  const safeEsc = typeof esc === 'function' ? (value) => esc(String(value ?? '')) : fallbackEsc;

  const category = typeof run.category === 'string' ? run.category.trim() : '';
  const lanes = Array.isArray(run.lanes)
    ? run.lanes.filter((lane) => lane && typeof lane === 'object')
    : [];
  const commands = Array.isArray(run.commands)
    ? run.commands
        .filter((cmd) => typeof cmd === 'string')
        .map((cmd) => cmd.trim())
        .filter(Boolean)
    : [];

  if (!category && lanes.length === 0 && commands.length === 0) {
    return '';
  }

  const counts = {
    running: 0,
    failed: 0,
    queued: 0,
    done: 0,
    reused: 0,
    stopped: 0,
    other: 0,
  };

  const laneItems = lanes.map((lane) => {
    const rawTool = typeof lane.tool === 'string' ? lane.tool.trim() : '';
    const toolKey = Object.prototype.hasOwnProperty.call(TOOL_LABELS, rawTool) ? rawTool : 'unknown';
    const toolLabel = toolKey !== 'unknown' ? TOOL_LABELS[toolKey] : rawTool || '未知工具';

    const rawStatus = typeof lane.status === 'string' ? lane.status.trim() : '';
    const statusKey = Object.prototype.hasOwnProperty.call(STATUS_LABELS, rawStatus)
      ? rawStatus
      : 'unknown';
    const statusLabel = statusKey !== 'unknown' ? STATUS_LABELS[statusKey] : rawStatus || '未知状态';

    if (statusKey !== 'unknown') {
      counts[statusKey] += 1;
    } else {
      counts.other += 1;
    }

    const paths = Array.isArray(lane.paths)
      ? lane.paths
          .filter((p) => typeof p === 'string')
          .map((p) => p.trim())
          .filter(Boolean)
      : [];
    const message = typeof lane.message === 'string' ? lane.message.trim() : '';
    const duration = formatDuration(lane.seconds);

    const parts = [
      `<span class="lane-tool">${safeEsc(toolLabel)}</span>`,
      `<span class="lane-status" aria-label="${safeEsc(`状态：${statusLabel}`)}">${safeEsc(statusLabel)}</span>`,
    ];

    if (duration) {
      parts.push(
        `<span class="lane-time" title="${safeEsc(`耗时 ${duration}`)}">${safeEsc(duration)}</span>`
      );
    }

    if (paths.length > 0) {
      const fullPaths = paths.join('、');
      const shortPaths = summarizePaths(paths);
      parts.push(
        `<code class="lane-paths" title="${safeEsc(fullPaths)}">${safeEsc(shortPaths)}</code>`
      );
    }

    if (message) {
      const shortMsg = compactText(message, 120);
      parts.push(
        `<span class="lane-msg" title="${safeEsc(message)}">${safeEsc(shortMsg)}</span>`
      );
    }

    return `<li class="lane-item lane-status-${statusKey}" data-tool="${toolKey}" data-status="${statusKey}">${parts.join(' ')}</li>`;
  });

  const statusSummaryParts = [];
  for (const key of STATUS_ORDER) {
    if (counts[key] > 0) {
      statusSummaryParts.push(`${STATUS_LABELS[key]}${counts[key]}`);
    }
  }
  if (counts.other > 0) {
    statusSummaryParts.push(`其他${counts.other}`);
  }

  const titleText = category ? `并行进度 · ${category}` : '并行进度';
  const metaParts = [];
  if (lanes.length > 0) {
    metaParts.push(
      statusSummaryParts.length > 0
        ? `共${lanes.length}路（${statusSummaryParts.join(' / ')}）`
        : `共${lanes.length}路`
    );
  }
  if (commands.length > 0) {
    metaParts.push(`命令${commands.length}条`);
  }
  const metaText = metaParts.join(' · ');

  const summaryTitleParts = [category ? `并行进度（${category}）` : '并行进度'];
  if (lanes.length > 0) {
    summaryTitleParts.push(
      statusSummaryParts.length > 0
        ? `共${lanes.length}路，${statusSummaryParts.join('、')}`
        : `共${lanes.length}路`
    );
  }
  if (commands.length > 0) {
    summaryTitleParts.push(`命令${commands.length}条`);
  }
  const summaryTitle = summaryTitleParts.join('：');

  const bodyParts = [];
  if (laneItems.length > 0) {
    bodyParts.push(
      `<ul class="lane-list" aria-label="并行执行通道">${laneItems.join('')}</ul>`
    );
  }

  if (commands.length > 0) {
    const cmdItems = commands.map((cmd) => {
      const shortCmd = compactText(cmd, 140);
      return `<li class="lane-command"><code title="${safeEsc(cmd)}">${safeEsc(shortCmd)}</code></li>`;
    });
    bodyParts.push(
      `<div class="lane-commands" aria-label="执行命令"><span class="lane-commands-title">${safeEsc(`命令（${commands.length}）`)}</span><ul class="lane-command-list">${cmdItems.join('')}</ul></div>`
    );
  }

  const openAttr = counts.running > 0 ? ' open' : '';
  const summaryMetaHtml = metaText ? ` <span class="lane-meta">${safeEsc(metaText)}</span>` : '';

  return `<details class="lane-evidence"${openAttr} aria-live="polite"><summary title="${safeEsc(summaryTitle)}"><span class="lane-title">${safeEsc(titleText)}</span>${summaryMetaHtml}</summary>${bodyParts.join('')}</details>`;
}

export default laneEvidence;
