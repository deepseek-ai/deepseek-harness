/** Render one comparison at a time from the data embedded by the CLI. */
export function workbench(data, embedded, lines, buildFileTree) {
  const repository = 'https://github.com/' + data.repository
  const format = (n) => n.toLocaleString('en-US')
  const count = (n, a, b = a + 's') => format(n) + ' ' + (n === 1 ? a : b)
  const esc = (s) =>
    String(s ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;')
  const code = (s) => `<code>${esc(s)}</code>`
  const icon = (name, w = 16) =>
    `<svg width="${w}" height="${w}" aria-hidden="true"><use href="#icon-${name}"/></svg>`
  const pill = (s, c = '') => `<span class="pill ${c}">${esc(s)}</span>`
  const diff = (a, d) =>
    `<span class="delta">${a ? `<b>+${format(a)}</b>` : ''}${d ? `<i>−${format(d)}</i>` : ''}</span>`
  const sum = (xs, fn) => xs.reduce((s, x) => s + fn(x), 0)
  const unique = (xs) => [...new Set(xs)]
  const group = (xs, key) => [...Map.groupBy(xs, key)]
  const byCount = (xs, key) => group(xs, key).sort((a, b) => b[1].length - a[1].length)
  const more = (title, body, open = false, members) =>
    `<details${reviewerAttribute(members)}${open ? ' open' : ''}><summary>${icon('chevron-right', 14)}<span>${title}</span></summary>${body}</details>`
  const outbound = (url, t) => {
    if (!data.repository) {
      if (t === 'GitHub' || t === 'Source') return ''
      return t
    }
    return `<a class="external" href="${esc(url)}" rel="noreferrer" target="_blank">${t}${icon('arrow-up-right', 14)}</a>`
  }
  function atLine(side, line) {
    return (side === 'base' ? 'b' : 'h') + line
  }
  const link = (id, label, style = 'link') => {
    if (embedded) {
      const [, view, file, number] = id.split('/')
      if (view !== 'file' || !files[Number(file)]) return label
      const f = files[Number(file)]
      const base = number?.startsWith('b') || f.status === 'D'
      const line = Number(number?.slice(1))
      const path = (base ? f.oldPath : f.path).split('/').map(encodeURIComponent).join('/')
      const ref = base ? pr.base : pull.headRefOid
      return outbound(
        repository + '/blob/' + ref + '/' + path + (line ? '#L' + line : ''),
        label,
      )
    }
    const active = style.split(' ').some(name => ['active', 'selected', 'current'].includes(name))
    const current = active ? ' aria-current="page"' : ''
    return `<a class="${style}" href="${esc(id)}"${current}>${label}</a>`
  }
  const path = (p) => {
    const pos = p.lastIndexOf('/') + 1
    return `<span class="path"><span>${esc(p.slice(0, pos))}</span><b>${esc(p.slice(pos))}</b></span>`
  }
  const panel = (title, body, meta = '') =>
    `<section class="panel"><div class="panelhead"><h3>${title}</h3>${meta}</div>${body}</section>`
  const hint = (s, alert = false) =>
    `<div class="note${alert ? ' alert' : ''}">${icon(alert ? 'circle-alert' : 'file-text', 15)}<div>${s}</div></div>`
  const heading = (title, subtitle = '', options = '') =>
    `<div class="heading"><h2>${esc(title)}</h2><span class="muted">${subtitle}</span><div class="space"></div>${options}</div>`
  const caption = (name, extra = '') => `<div class="caption">${name}<span>${extra}</span></div>`
  const roleNames = {
    all: 'All changes',
    code: 'Core code',
    tests: 'Tests',
    locale: 'Locale',
    media: 'Media',
    docs: 'Docs',
    config: 'Config & tooling',
    generated: 'Generated',
    output: 'Expected output',
  }
  const names = {
    ...roleNames,
    api: 'Public API',
    tools: 'Tool schemas',
    persistence: 'Persistence',
    dependencies: 'Dependencies',
    repeat: 'Repeated patches',
    replace: 'Substitutions',
    titles: 'Test titles',
  }
  const glyph = {
    all: 'files',
    code: 'code-xml',
    tests: 'flask-conical',
    locale: 'languages',
    media: 'image',
    docs: 'book-open',
    config: 'settings',
    generated: 'archive',
    output: 'file-text',
    api: 'braces',
    tools: 'blocks',
    persistence: 'database',
    dependencies: 'package',
    repeat: 'repeat-2',
    replace: 'replace',
    titles: 'file-code',
  }
  const state = (p) =>
    p.isDraft
      ? 'Draft'
      : { open: 'Open', closed: 'Closed', merged: 'Merged', local: 'Local' }[p.state] || p.state
  const stateColor = (p) =>
    p.isDraft ? '' : { open: 'green', merged: 'violet', closed: 'red' }[p.state] || ''
  function tagFor(r) {
    if (r.before === undefined) return pill('Added', 'green')
    if (r.after === undefined) return pill('Removed', 'red')
    return pill('Changed', 'blue')
  }
  let pr, files, pull, view, arg, sub, stats, returnIndex, scopes, scope
  const folded = new Map()
  let showEmpty = false
  function reviewerOptions() {
    const ids = [...files.keys()]
    const all = { id: 'reviewer-all', value: '', label: 'All files', files: ids }
    if (!pr.reviewers) return [all]
    const assigned = new Set()
    const reviewers = pr.reviewers.map(({ login, files: indices }, i) => {
      for (const file of indices) assigned.add(file)
      const label = '@' + login
      return { id: 'reviewer-' + (i + 1), value: label, label, files: indices }
    })
    const unassigned = ids.filter(i => !assigned.has(i))
    return [all, ...reviewers, { id: 'reviewer-unassigned', value: 'unassigned', label: 'Unassigned', files: unassigned }]
  }
  function reviewerPicker() {
    if (!pr.reviewers) return ''
    const options = scopes.map(s =>
      `<option value="${esc(s.value)}"${s === scope ? ' selected' : ''}>${esc(s.label)} · ${format(s.files.length)}</option>`,
    )
    return `<div class="reviewer-picker"><label for="reviewer">Reviewer</label>
      <select id="reviewer" title="${esc(scope.label)}">${options.join('')}</select></div>`
  }
  const filePage = key => key === 'file' || Object.hasOwn(roleNames, key)
  function selectReport(report, reviewer) {
    pr = report
    pull = pr.pull
    files = pr.files
    scopes = reviewerOptions()
    scope = scopes.find(s => s.value === reviewer) ?? scopes[0]
    stats = fileCounts()
  }
  function reviewerQuery(value) {
    if (!value) return ''
    return '?reviewer=' + encodeURIComponent(value)
  }
  function route(...parts) {
    const hash = '#' + [pull.number, ...parts].map(encodeURIComponent).join('/')
    if (filePage(parts[0])) return hash + reviewerQuery(scope.value)
    return hash
  }
  const to = (v, t, ...args) => link(route(v, ...args), t)
  const gotoRef = (src, t) => to('file', t, src.file, atLine(src.side, src.line))
  const full = (i, t = 'Full diff') => to('file', t, i)
  const roll = (files) =>
    diff(
      sum(files, (f) => f.additions),
      sum(files, (f) => f.deletions),
    )
  function filesInGroup(key) {
    if (key === 'all') return scope.files
    return scope.files.filter(i => files[i].role === key)
  }
  function fileCounts() {
    const result = Object.fromEntries(
      Object.keys(roleNames).map(g => [g, filesInGroup(g).length]),
    )
    return {
      ...result,
      api: pr.declarations.length,
      tools: pr.tools.length,
      persistence: pr.persistence.roots.length,
      dependencies: pr.dependencies.length,
      repeat: pr.repeated.length,
      replace: pr.replacements.length,
      titles: pr.cases.added.length + pr.cases.removed.length,
    }
  }
  function initial() {
    if (pr.declarations.length || pr.tools.length || pr.persistence.roots.length) {
      const options = ['api', 'tools', 'persistence'].filter((x) => stats[x])
      if (
        options.includes('tools') &&
        pr.tools.some((t) => t.changes.some((item) => item.kind !== 'same-content'))
      )
        return 'tools'
      if (options.includes('persistence')) return 'persistence'
      if (options.includes('api')) return 'api'
      return 'tools'
    }
    return stats.code ? 'code' : 'all'
  }
  function scopeLabel(n) {
    return esc(names[n.scope] || { git: 'Git', encoding: 'Text encoding', sources: 'Source analysis' }[n.scope] || n.scope)
  }
  function analysisNotice(n) {
    const file = files[n.file]
    const target = file ? '<p>' + full(n.file, path(file.path)) + '</p>' : ''
    return more('Analysis limits · ' + scopeLabel(n), '<div class="pad">' + esc(n.message) + target + '</div>')
  }
  function navigation(keys, label, heading, fileGroups = false) {
    const empty = fileGroups && keys.some(k => k !== 'all' && !stats[k])
    const checked = showEmpty ? ' checked' : ''
    const toggle = empty
      ? `<label class="empty-groups"><input id="show-empty" type="checkbox"${checked}>Show empty groups</label>`
      : ''
    return `<nav aria-label="${esc(label)}">${caption(label, heading)}${keys
      .map((k) => {
        const other =
          (k === 'api' && pr.generatedEntries.length) || (k === 'tools' && pr.toolSources.length) || (k === 'persistence' && pr.persistence.storage.length)
        const dependsOnSource = ['api', 'tools', 'persistence', 'titles'].includes(k)
        const unread = pr.notices.some((n) => n.scope === k || (dependsOnSource && n.scope === 'sources'))
        let number = format(stats[k])
        if (!stats[k] && other) number = 'src'
        if (!stats[k] && unread) number = '?'
        const inactive = number === '0' && k !== 'all' ? 'empty' : ''
        return link(
          route(k),
          `${icon(glyph[k])}<span>${names[k]}</span><b>${number}</b>`,
          'navlink ' + (view === k ? 'selected' : inactive),
        )
      })
      .join('')}${toggle}</nav>`
  }
  function side() {
    const stack = data.stack
      ? `<div class="stacktop">${icon('layers')} ${outbound(repository + '/stack/' + data.stack, 'Stack #' + data.stack)}<span>${data.reports.length} PRs</span></div>` +
        data.reports
          .map(({ pull: p }, j) =>
            link(
              '#' + p.number,
              `<span>${j + 1}</span><div><b>#${p.number}</b> <small>${state(p)}</small><p title="${esc(p.title)}">${esc(p.title.replace(/^[a-z-]+(?:\([^)]*\))?!?: /i, ''))}</p></div>`,
              'layer ' + (p.number === pull.number ? 'active' : ''),
            ),
          )
          .join('')
      : `<div class="single">${icon('git-branch')}${code(pull.headRefName)}<small>into ${esc(pull.baseRefName)}</small></div>`
    const coverage = scope.value ? 'Entire PR' : ''
    return `<aside><div class="layers">${stack}</div>${reviewerPicker()}
      ${navigation(Object.keys(roleNames), 'File groups', 'Files', true)}
      ${coverage && `<small class="report-label">${coverage}</small>`}
      ${navigation(['api', 'tools', 'persistence', 'dependencies'], 'Interfaces', coverage)}
      ${navigation(['repeat', 'replace', 'titles'], 'Review', coverage)}
      <div class="legend"><details><summary>File groups and symbols</summary>
      Locale contains language dictionaries. Media contains images, fonts, audio and video.
      Tests includes drivers and inputs. Expected output includes recorded sessions and expected files.
      Package and app SKILL.md files count as Core code. Config &amp; tooling includes manifests and unclassified data.
      <b>src</b> marks source candidates. <b>?</b> means analysis was incomplete.</details></div></aside>`
  }
  function banner() {
    const subject = pull.title.match(/^([a-z-]+(?:\([^)]*\))?!?): (.*)$/i)
    const title = subject ? subject[2].replace(/^./, (c) => c.toUpperCase()) : pull.title
    const warning = pr.notices.length
      ? hint('<span data-analysis-limit><strong>Incomplete analysis</strong></span> · ' + unique(pr.notices.map(scopeLabel)).join(', ') + '. Check the full diff.', true)
      : ''
    return warning + `<div class="intro"><div class="facts">${outbound(repository + '/pull/' + pull.number, '#' + pull.number)}${pill(state(pull), stateColor(pull))}${subject ? code(subject[1]) : ''}<span class="space"></span><span class="slug">${esc(data.repository || 'Local comparison')}</span></div>
   <h1>${esc(title)}</h1><div class="facts">${pull.author ? '<span>' + esc(pull.author) + '</span><i>·</i>' : ''}${pull.commitCount ? count(pull.commitCount, 'commit') + '<i>·</i>' : ''}${outbound(repository + '/compare/' + pr.base + '...' + pull.headRefOid, code(pr.base.slice(0, 9) + ' → ' + pull.headRefOid.slice(0, 9)))}<i>·</i>${link('#' + pull.number + '/all', count(files.length, 'file'))}${roll(files)}</div></div>`
  }
  function split(sections, index, extra = '') {
    const body = sections.map(html => `<div class="entry">${html}</div>`).join('')
    return `<div class="split${extra}"><div>${body}</div>${index}</div>`
  }
  function grouped(rows, title, content) {
    const sections = rows.map((_, i) => content(i))
    if (embedded) return sections.join('')
    const items = rows.map(([key, name, size]) =>
      link(route(view, key), `<span>${name}</span><small>${size}</small>`, 'item'),
    )
    const index = `<div class="rail">${caption(title, rows.length)}${items.join('')}</div>`
    return split(sections, index)
  }
  // The preview uses internal control IDs so GitHub logins never enter CSS selectors.
  function reviewerAttribute(members) {
    if (!members) return ''
    return ` data-reviewers="${[...members].join(' ')}"`
  }
  function treeRows(indices, renderFile, audience) {
    const closed = embedded ? undefined : folded.get(route(view))
    function rows(nodes, parent) {
      return nodes.map((node) => {
        if (node.kind === 'file') {
          const name = esc(node.name).replace(/\.(?=[^.]+\.)/g, '<wbr>.')
          const members = audience?.byFile[node.index]
          if (members) for (const id of members) parent.add(id)
          return renderFile(node.index, name, members)
        }
        const dir = esc(node.path)
        const open = !closed?.has(node.path)
        const label = node.name.split('/').map(esc).join('/<wbr>')
        const members = audience ? new Set() : undefined
        const children = rows(node.children, members)
        if (members) for (const id of members) parent.add(id)
        return `<details class="tree-folder" data-path="${dir}"${reviewerAttribute(members)}${open ? ' open' : ''}>
          <summary title="${dir}">${icon('chevron-right', 13)}
            <span class="folder-icon">${icon('folder', 15)}${icon('folder-open', 15)}</span>
            <span class="tree-name">${label}</span><small title="${count(node.count, 'file')}">${format(node.count)}</small>
          </summary><div class="tree-children">${children}</div></details>`
      }).join('')
    }
    return rows(buildFileTree(files, indices), audience?.members)
  }
  function fileSplit(indices, title, metric, renderFile) {
    // Traverse once so the reading order always follows the compact tree.
    const sections = []
    const items = treeRows(indices, (i, name) => {
      sections.push(renderFile(i))
      return `<a class="tree-file" href="${route(view, i)}" title="${esc(files[i].path)}">
        ${icon('file', 14)}<span class="tree-name">${name}</span><small>${metric(i)}</small></a>`
    })
    const controls = indices.some(i => files[i].path.includes('/'))
      ? `<button type="button" aria-label="Expand all folders" title="Expand all folders" data-expand="true">${icon('chevrons-up-down')}</button>
         <button type="button" aria-label="Collapse all folders" title="Collapse all folders" data-expand="false">${icon('chevrons-down-up')}</button>`
      : ''
    const neighbors = indices.length > 1
      ? `<a rel="prev" aria-label="Previous file" title="Previous file">${icon('chevron-right')}</a>
         <a rel="next" aria-label="Next file" title="Next file">${icon('chevron-right')}</a>`
      : ''
    const tree = `<div class="rail file-tree" role="navigation" aria-label="${title}" data-view="${route(view)}">
      <div class="tree-header">${caption(title, indices.length)}${neighbors}${controls}</div>${items}</div>`
    return split(sections, tree, ' file-split')
  }
  const columns = (items, headers) =>
    `<div class="grid"><table><thead><tr>${headers.map((s) => `<th>${esc(s)}</th>`).join('')}</tr></thead><tbody>${items.map((row) => `<tr>${row.map((s, i) => `<td data-label="${esc(headers[i])}">${s}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  function fileRows(ids) {
    return ids
      .map((i) => {
        const f = files[i]
        return link(
          route('file', i),
          `<span class="status ${f.status}">${f.status}</span>${path(f.path)}<span class="space"></span>${diff(f.additions, f.deletions)}${icon('chevron-right', 14)}`,
          'fileRow',
        )
      })
      .join('')
  }
  function tokens(str, marks) {
    let offset = 0
    // Offsets refer to source characters, before HTML escaping and syntax coloring.
    function paint(part) {
      if (!part || !marks?.length) return esc(part)
      const start = offset
      offset += part.length
      let out = '', pos = 0
      for (const [a, b] of marks) {
        if (a >= offset) break
        if (b <= start) continue
        const from = Math.max(a - start, 0), to = Math.min(b - start, part.length)
        out += esc(part.slice(pos, from)) + '<mark>' + esc(part.slice(from, to)) + '</mark>'
        pos = to
      }
      return out + esc(part.slice(pos))
    }
    if (str.length > 550) return paint(str)
    if (/^\s*(?:\/\/|\* |\/\*)/.test(str)) return `<span class="comment">${paint(str)}</span>`
    return str
      .split(
        /('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\b(?:export|interface|type|async|function|class|readonly|private|public|import|from|let|const|return|throw|await|new|static|else|if|keyof|infer|typeof|implements|in|abstract|protected|declare|namespace|extends|as|is|asserts|unique)\b|\b(?:true|false|number|string|null|undefined|boolean|unknown|never|any|object|symbol|bigint|[A-Z]\w*)\b)/g,
      )
      .map((s, j) => {
        if (j % 2 === 0) return paint(s)
        let kind = 'kw'
        if (/^['"]/.test(s)) kind = 'lit'
        else if (/^(?:[A-Z]|(?:string|number|boolean|object|void|never|unknown|any|symbol|bigint)$)/.test(s)) kind = 'type'
        return '<span class="' + kind + '">' + paint(s) + '</span>'
      })
      .join('')
  }
  function row(l, match = 0, highlight = '') {
    const onBase = String(match).startsWith('b')
    const line = Number(String(match).slice(1))
    const sought = line > 0 && line === (onBase ? l.base : l.head)
    let body = tokens(l.text)
    const at = l.text.indexOf(highlight)
    if (highlight && at >= 0)
      body =
        tokens(l.text.slice(0, at)) +
        '<mark>' +
        esc(highlight) +
        '</mark>' +
        tokens(l.text.slice(at + highlight.length))
    if (l.text.length > 650)
      body = more(
        esc(l.text.slice(0, 160)) + '… ' + format(l.text.length) + ' characters',
        body,
        sought || Boolean(highlight && at >= 0),
      )
    return `<div class="line ${({ '+': 'add', '-': 'remove' })[l.op] || ''} ${sought ? 'sought' : ''}"><span>${l.base || ''}</span><span>${l.head || ''}</span><i>${l.op === '-' ? '−' : esc(l.op)}</i><code>${body || ' '}</code></div>`
  }
  // Keep artwork in the browser's image context. Never insert a PR's SVG markup into the document.
  function previewSvg(file, source, match = '') {
    if (!file.svg) return source
    function image(id, side, name) {
      if (!id) return ''
      return `<figure class="svg-side"><figcaption>${side}</figcaption>
        <svg role="img" aria-label="${side} · ${esc(name)}"><use href="#${esc(id)}"/></svg></figure>`
    }
    const base = image(file.svg.base, 'Base', file.oldPath)
    const head = image(file.svg.head, 'Head', file.path)
    const diff = source && more('SVG source diff', source, /^[bh][1-9]\d*$/.test(match))
    return `<div class="svg-comparison">${base}${head}</div>${diff}`
  }
  function patch(i, match = 0) {
    let back = ''
    if (view === 'all' && String(i) === arg && pr.declarations[returnIndex]?.source?.file === i)
      back = to('api', 'Back to API', i, returnIndex)
    if (view === 'all' && String(i) === arg && returnIndex === 'persistence')
      back = to('persistence', 'Back to Persistence')
    const f = files[i]
    const onBase = f.status === 'D' || String(match).startsWith('b')
    const target =
      repository +
      '/blob/' +
      (onBase ? pr.base : pull.headRefOid) +
      '/' +
      (onBase ? f.oldPath : f.path).split('/').map(encodeURIComponent).join('/')
    const content = f.hunks
      .map(
        (h) =>
          `<div class="hunk"><code>@@ −${h.oldStart} +${h.newStart}</code><span>${esc(h.context)}</span></div>${lines(
            h,
          )
            .map((l) => row(l, match))
            .join('')}`,
      )
      .join('')
    const meta = f.metadata.length ? `<pre class="meta">${esc(f.metadata.join('\n'))}</pre>` : ''
    const body = content || hint(f.binary ? 'Git reports binary content. Open the source to inspect the file.' : 'No changed text in this file.')
    return `<article class="patch" id="patch-${i}"><div class="filetop"><span class="status ${f.status}">${f.status}</span>${path(f.path)}<span class="space"></span>${diff(f.additions, f.deletions)}${back}${outbound(target, 'Source')}</div>
  ${f.oldPath !== f.path ? `<div class="pad">From ${path(f.oldPath)}</div>` : ''}${previewSvg(f, meta + body, match)}</article>`
  }
  function scopedTitle(title) {
    if (!scope.value) return title
    if (view === 'all') {
      if (scope.value === 'unassigned') return 'Unassigned files'
      return 'Files for ' + scope.label
    }
    return scope.label + ' · ' + title
  }
  // A reviewer can own only a subset of the copies, including none of the original first files.
  function duplicates(ids) {
    const included = new Set(ids)
    return pr.repeated.flatMap(group => group.filter(i => included.has(i)).slice(1))
  }
  const copyLabel = n => 'Show ' + count(n, 'duplicate patch', 'duplicate patches')
  function filesView() {
    const ids = filesInGroup(view)
    const filtered = ids.map((i) => files[i])
    const copies = duplicates(ids)
    const toggle = copies.length
      ? `<label class="copies"><input id="show-copies" type="checkbox">${copyLabel(copies.length)}</label>`
      : ''
    const head = heading(
      scopedTitle(roleNames[view]),
      `${count(ids.length, 'file')} ${roll(filtered)}`,
      toggle + (view === 'tests' ? to('titles', 'Test titles') : ''),
    )
    if (!ids.length) return head + hint('No files in this selection.')
    return head + fileSplit(ids, 'Files', i => fullText(files[i]), i =>
      patch(i, String(i) === arg ? sub : ''),
    )
  }

  function titleGroups() {
    return byCount([...pr.cases.removed, ...pr.cases.added], t => t.source.file)
  }
  function tagForTitle(t) {
    return t.source.side === 'head' ? pill('Added', 'green') : pill('Removed', 'red')
  }
  function testTitles() {
    const groups = titleGroups()
    const header = heading(
      'Test title changes',
      `${pill('+ ' + pr.cases.added.length, 'green')} ${pill('− ' + pr.cases.removed.length, 'red')}`,
      to('tests', 'Test files'),
    )
    if (!groups.length) return header + hint('No added or removed literal it() or test() titles matched.')
    const byFile = new Map(groups)
    const item = (r) =>
      link(
        route('file', r.source.file, atLine(r.source.side, r.source.line)),
        `${tagForTitle(r)}<span>${esc(r.title)}</span><code>L${r.source.line}</code>`,
        'case',
      )
    return (
      header +
      hint(
        'Test names are compared per file. Renamed titles appear on both sides. A parameterized declaration counts once, independent of test execution.',
      ) +
      fileSplit([...byFile.keys()], 'Test files', i => format(byFile.get(i).length), i =>
        panel(path(files[i].path), byFile.get(i).map(item).join(''), full(i)),
      )
    )
  }
  function signature(r) {
    const before = r.before?.split('\n') ?? []
    const after = r.after?.split('\n') ?? []
    const runs = r.signatureRuns ?? [
      { op: 'remove', count: before.length },
      { op: 'add', count: after.length },
    ]
    let base = 0, head = 0
    const rows = []
    for (const { op, count, marks } of runs) {
      const tag = { remove: 'del', add: 'ins', same: 'div' }[op]
      for (let i = 0; i < count; i++) {
        const line = op === 'remove' ? before[base] : after[head]
        if (op !== 'add') base++
        if (op !== 'remove') head++
        rows.push(`<${tag} class="signature-line ${op}"><code>${tokens(line, marks)}</code></${tag}>`)
      }
    }
    return `<div class="signature">${rows.join('')}</div>`
  }
  function declarationRow(r) {
    const index = pr.declarations.indexOf(r)
    const jump = (line, t) => link(route('file', r.source.file, line, index), t, 'link api-jump')
    const primary = atLine(r.source.side, r.source.line)
    const links =
      r.baseLine && r.headLine
        ? `<span>View diff</span> ${jump(atLine('base', r.baseLine), 'Base L' + r.baseLine)} ${jump(atLine('head', r.headLine), 'Head L' + r.headLine)}`
        : jump(primary, 'View diff · L' + r.source.line)
    return `<div class="decl" id="decl-${index}"><div class="rowtitle">${tagFor(r)}${jump(primary, code(r.name))}<span class="space"></span><small>${r.scope}</small><div class="diff-links">${links}</div></div>
      ${signature(r)}</div>`
  }

  function generatedEntries() {
    if (!pr.generatedEntries.length) return ''
    const rows = pr.generatedEntries.map(({ output, input, side }) => {
      const sha = side === 'head' ? pull.headRefOid : pr.base
      const url = repository + '/blob/' + sha + '/' + input.split('/').map(encodeURIComponent).join('/')
      return '<div class="pad">' + path(output) + ' ← ' + outbound(url, path(input)) + ' · ' + side + '</div>'
    })
    return more('Generated exports · ' + count(rows.length, 'source link'), rows.join(''))
  }
  function api() {
    const records = pr.declarations
    const byFile = Map.groupBy(records, r => r.source.file)
    const header = heading(
      names.api,
      count(records.length, 'declaration') + ' · ' + count(byFile.size, 'file'),
    ) + generatedEntries()
    if (!byFile.size)
      return (
        header +
        hint(
          'No matching explicit declaration changes. Generated exports link to their package entry points.',
        )
      )
    return (
      header +
      fileSplit([...byFile.keys()], 'Source files', i => format(byFile.get(i).length), i =>
        panel(path(files[i].path), declarations(byFile.get(i)), full(i)),
      ) +
      hint(
        'Explicit TypeScript signatures reached through manifest type exports and local re-exports, plus interface augmentations. Members count separately. A signature change does not determine compatibility.',
      )
    )
  }
  function declarations(rs) {
    const owners = new Set(rs.filter((r) => !r.before || !r.after).map((r) => r.name))
    const children = (r) => rs.filter((m) => m.name.startsWith(r.name + '.') && owners.has(r.name))
    const sorted = rs
      .filter((r) => !rs.some((m) => m !== r && owners.has(m.name) && r.name.startsWith(m.name + '.')))
      .sort((a, b) => Number(!b.after) - Number(!a.after) || Number(!a.before) - Number(!b.before))
    return sorted
      .map(
        (r) =>
          declarationRow(r) +
          (children(r).length
            ? more(
                'Show ' + count(children(r).length, 'member') + ' of ' + code(r.name),
                children(r).map(declarationRow).join(''),
                sorted.length === 1 || children(r).includes(pr.declarations[sub]),
              )
            : ''),
      )
      .join('')
  }
  function repeat() {
    const n = sum(pr.repeated, (x) => x.length - 1)
    const header = heading('Repeated patches', count(pr.repeated.length, 'group'))
    if (!n) return header + hint('No repeated full patches matched within a file group.')
    const groups = pr.repeated.map(ids => {
      const file = files[ids[0]]
      return [ids[0], `<small>${roleNames[file.role]}</small>${esc(file.path.split('/').at(-1))}`, ids.length]
    })
    return (
      header +
      hint(
        `${count(n, 'duplicate occurrence')} across ${count(groups.length, 'group')}. Ordered additions, deletions and change boundaries match. Each file shows its own context.`,
      ) +
      grouped(groups, 'Copies', j => {
        const ids = pr.repeated[j]
        return caption('Group ' + (j + 1), count(ids.length, 'file')) +
          patch(ids[0]) + more(copyLabel(ids.length - 1), ids.slice(1).map(i => patch(i)).join(''), ids.some(i => String(i) === sub))
      })
    )
  }
  const fullText = (f) => diff(f.additions, f.deletions)
  function substitutionRows(file, hit, change) {
    const before = file.base.get(hit.oldLine)
    const after = file.head.get(hit.newLine)
    return row(before, 0, change.before) + row(after, 0, change.after)
  }
  function substitutions() {
    const header = heading('Recurring substitutions', count(pr.replacements.length, 'group'))
    if (!pr.replacements.length)
      return header + hint('No recurring token substitutions matched in paired source lines.')
    const label = (r) =>
      `<code class="cut">${esc(r.before)}</code><span class="arrow"> → </span><code class="put">${esc(r.after)}</code>`
    // Multiple substitutions can refer to the same patch or even the same pair of lines.
    const patches = new Map()
    function matches(i, items, change) {
      if (!patches.has(i)) {
        const base = new Map(), head = new Map()
        for (const hunk of files[i].hunks) {
          for (const line of lines(hunk)) {
            if (line.base) base.set(line.base, line)
            if (line.head) head.set(line.head, line)
          }
        }
        patches.set(i, { base, head })
      }
      const file = patches.get(i)
      return panel(
        path(files[i].path),
        items.map(x =>
          `<div class="match">${substitutionRows(file, x, change)}<div class="context">${gotoRef({ file: i, side: 'head', line: x.newLine }, 'Context · L' + x.newLine)}</div></div>`,
        ).join(''),
        full(i),
      )
    }
    const groups = pr.replacements.map((r, j) => [j, label(r), r.occurrences.length])
    return (
      header +
      hint(
        'Repeated token changes on equal-length replacement blocks. The shared member nearest the edit stays visible. Counts use distinct line pairs, including comments.',
      ) +
      grouped(groups, 'Line pairs', j => {
        const change = pr.replacements[j]
        const hits = byCount(change.occurrences, r => r.file)
        return `<div class="pair">${label(change)}<div class="space"></div><small>${count(change.occurrences.length, 'line pair')} · ${count(hits.length, 'file')}</small></div>` +
          hits.map(([i, items]) => matches(i, items, change)).join('')
      })
    )
  }
  function dependencies() {
    const list = byCount(pr.dependencies, (r) => r.name)
    const header = heading(
      'Dependency changes',
      count(pr.dependencies.length, 'edit') + ' · ' + count(list.length, 'dependency', 'dependencies'),
    )
    if (!list.length) return header + hint('No direct dependency key or version changes in package.json.')
    const groups = list.map(([name, items]) => [name, code(name), items.length])
    return (
      header +
      grouped(groups, 'Dependency', j => {
        const [name, items] = list[j]
        return panel(
          code(name),
          columns(
            items.map((r) => [
              gotoRef(r.source, esc(r.package)),
              code(r.section),
              r.before ? `<span class="cut">${esc(r.before)}</span>` : '—',
              r.after ? `<span class="put">${esc(r.after)}</span>` : '—',
            ]),
            ['Consumer', 'Section', 'Base', 'Head'],
          ),
          count(items.length, 'edit'),
        )
      }) +
      hint('Direct manifest entries only. Each section is compared independently. Follow a consumer to its manifest diff.')
    )
  }
  function metrics(pairs) {
    return `<div class="metrics">${pairs.map(([label, value]) => `<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('')}</div>`
  }
  function candidates(rows, title) {
    if (!rows.length) return ''
    const byFile = byCount(rows, (r) => r.source.file)
    const body = byFile
      .map(
        ([i, rs]) =>
          `<div class="source"><div>${full(i, path(files[i].path))}</div>${rs.map((r) => `<div class="source-row">${gotoRef(r.source, (r.source.side === 'base' ? '−' : '+') + ' ' + esc(r.name) + ' · L' + r.source.line)}${r.fields.length ? `<code>${esc(r.fields.join(' · '))}</code>` : ''}</div>`).join('')}</div>`,
      )
      .join('')
    return more(title + ' · ' + count(byFile.length, 'file'), body, true)
  }
  function fieldPath(s) {
    if (!s || s === '$') return '<span>Root</span>'
    return s
      .split(/(\[[^\]]*\])/)
      .map((part) => {
        if (part.startsWith('[')) return `<span class="branch">${esc(part)}</span>`
        return part
          .split('.')
          .filter((k) => k && k !== '$')
          .map((k) => `<span>${esc(k)}</span>`)
          .join('<i>›</i>')
      })
      .join('')
  }
  function val(x) {
    if (x === undefined) return '<small>—</small>'
    return x.length > 190 ? more(code(x.slice(0, 130) + '…'), code(x)) : code(x)
  }
  function schemaFlow(rows) {
    function color(r) {
      if (r.before === undefined) return 'green'
      return r.after === undefined ? 'red' : 'blue'
    }
    const items = rows.map(
      (r) => `<div class="field">
    <div class="fieldtop"><div class="trail">${fieldPath(r.path)}</div>${pill(r.label, color(r))}</div>
    <div class="values">${r.before === undefined ? '' : `<div class="before"><b>−</b>${val(r.before)}</div>`}${r.after === undefined ? '' : `<div class="after"><b>+</b>${val(r.after)}</div>`}</div>
  </div>`,
    )
    return (
      items.slice(0, 14).join('') +
      (items.length > 14 ? more(count(items.length - 14, 'more field'), items.slice(14).join('')) : '')
    )
  }

  // Put constraints beside their input. A constraint with no matching field remains visible.
  function separator(f) {
    if (f.before === undefined || f.after === undefined) return ''
    return ' → '
  }
  function inputTree(fields) {
    const properties = fields.filter(
      (f) => f.kind === 'structure',
    )
    const annotations = new Map()
    const rest = []
    for (const f of fields) {
      if (properties.includes(f)) continue
      const parent = f.path.slice(0, f.path.lastIndexOf('.'))
      if (properties.some((p) => p.path === parent)) {
        if (!annotations.has(parent)) annotations.set(parent, [])
        annotations.get(parent).push(f)
      } else rest.push(f)
    }
    const rows = properties.map((f) => {
      const info = annotations.get(f.path) || []
      const descriptions = info.filter((x) => x.kind === 'description')
      const constraints = info
        .filter((x) => x.kind !== 'description')
        .map((x) => {
          const key = x.path.slice(x.path.lastIndexOf('.') + 1)
          return `<div class="rule">${code(key)} ${x.before !== undefined ? val(x.before) : ''}${separator(x)}${x.after !== undefined ? val(x.after) : ''}</div>`
        })
        .join('')
      const type = (s, mode) => {
        const [presence, kind] = s.split(' · ')
        const color = presence === 'required' ? 'blue' : ''
        return `<span class="${mode}">${kind ? pill(presence, color) : ''} ${code(kind || presence)}</span>`
      }
      const value =
        (f.before === undefined ? '' : type(f.before, 'cut')) +
        (separator(f)) +
        (f.after === undefined ? '' : type(f.after, 'put'))
      const desc = descriptions
        .map(
          (x) =>
            `<small>${x.before !== undefined ? `<del>${esc(x.before)}</del> ` : ''}${esc(x.after)}</small>`,
        )
        .join('')
      return [
        `<span class="trail">${fieldPath(f.path)}</span>`,
        value,
        constraints + desc || '<span class="muted">—</span>',
      ]
    })
    return (
      (rows.length ? columns(rows, ['Input path', 'Presence and type', 'Rules and descriptions']) : '') +
      (rest.length ? more(count(rest.length, 'other field'), schemaFlow(rest)) : '')
    )
  }

  function methodMatrix(list) {
    const entries = []
    for (const t of list) {
      for (const change of t.changes) {
        if (change.kind === 'same-content') continue
        const constants = change.fields.filter((f) => f.path.endsWith('.method.const'))
        for (const f of constants) {
          const root = f.path.slice(0, -'.method.const'.length)
          const fields = change.fields.filter((x) => x.path === root || x.path.startsWith(root + '.'))
          const value = f.after ?? f.before
          const name = value.startsWith('"') ? JSON.parse(value) : value
          const label = files[t.file].path.split('/').slice(-3, -1).join('/')
          entries.push({ name, fields, root, change, label })
        }
      }
    }
    const groups = group(entries, (x) => x.name).filter(([, rows]) => rows.length > 1)
    if (!groups.length) return ''
    const large = groups.filter(([, rows]) => rows.length > 5)
    const caption = 'Methods shared by 2–5 changed artifacts. Copied definitions are excluded.'
    const extra = large.map(([name, rows]) => code(name) + ' (' + rows.length + ')').join(', ')
    const overflow = extra ? ' Larger groups appear in the details below · ' + extra : ''
    return hint(caption + overflow) + groups
      .filter(([, rows]) => rows.length <= 5)
      .map(([name, rows]) => {
        const paths = unique(
          rows.flatMap((r) =>
            r.fields
              .filter((f) => !['description', 'metadata'].includes(f.kind) && f.path !== r.root)
              .map((f) => f.path.slice(r.root.length + 1)),
          ),
        )
        const columnsData = paths.map((key) => {
          const fields = rows.map((r) => r.fields.find((f) => f.path === r.root + '.' + key))
          const items = fields.map((f) => (!f ? '—' : (f.after ?? f.before)))
          const differs = new Set(items).size > 1
          return [
            `<span class="trail">${fieldPath(key)}</span>`,
            ...items.map((v) => {
              if (!differs) return code(v)
              return pill(v, v === '—' ? '' : 'blue')
            }),
          ]
        })
        const heads = ['Changed field', ...rows.map((r) => r.label)]
        const links = rows.map((r) => gotoRef(r.change.source, esc(r.label) + ' ↗')).join(' · ')
        return panel(
          code(name) + ' · cross-artifact comparison',
          columns(columnsData, heads) +
            `<div class="pad matrixKeys">Highlighted cells differ. A dash means no matching change. ${links}</div>`,
        )
      })
      .join('')
  }



  function tools() {
    const list = pr.tools,
      changed = list.flatMap((t) => t.changes).filter((d) => d.kind !== 'same-content')
    const header = heading('Tool schemas', count(list.length, 'artifact'))
    const seen = list.filter((t) => t.copies.length)
    const empty = !list.length
      ? hint(
          'No changed tool catalog, recorded tool schema or native protocol schema matched. Runtime tool sets were not loaded.',
        )
      : ''
    const intro = list.length
      ? metrics([
          ['Changed definitions', changed.length],
          ['Unchanged definitions', sum(list, (t) => t.identical)],
          ['Copied definitions', sum(seen, (t) => t.changes.length)],
        ])
      : ''
    const matrix = methodMatrix(list)
    const comparisons = list
      .map((t) => {
        const i = t.file
        const header = `<div class="artifactCount"><span>Base <b>${t.before}</b></span>${icon('arrow-right', 14)}<span>Head <b>${t.after}</b></span><span class="space"></span>${full(i, 'Open patch')}</div>`
        const stamp = t.copies.length
          ? hint(
              'Identical to ' +
                count(t.copies.length, 'base file') +
                '. The snapshot adds no new tool definitions relative to those copies.',
            ) +
            more(
              'Base files',
              t.copies
                .map(
                  (p) =>
                    `<div class="pad">${outbound(repository + '/blob/' + pr.base + '/' + p.split('/').map(encodeURIComponent).join('/'), path(p))}</div>`,
                )
                .join(''),
            )
          : ''
        const show = (d) => {
          const label = { added: 'Added', removed: 'Removed', changed: 'Changed', 'same-content': 'Copied' }[d.kind]
          const color = { removed: 'red', added: 'green' }[d.kind] || 'blue'
          const title = `<div class="rowtitle">${pill(label, color)}${gotoRef(d.source, code(d.name))}<span class="space"></span><small>${esc(d.artifact)}</small></div>`
          const visual = inputTree(d.fields)
          if (t.changes.length > 4)
            return more(code(d.name) + ' · ' + label, gotoRef(d.source, esc(d.artifact) + ' · View source') + visual)
          return title + visual
        }
        const source = t.references
          ? hint(
              'Compared sources · ' + code(t.references.base || '—') + ' → ' + code(t.references.head || '—'),
            )
          : ''
        const body =
          header +
          source +
          stamp +
          (t.changes.length
            ? t.changes.map(show).join('')
            : hint('All parsed input definitions match across the two revisions.'))
        const copied = t.changes.filter(d => d.kind === 'same-content').length
        const changed = t.changes.length - copied
        const summary = [count(changed, 'change'), copied && count(copied, 'copy', 'copies')].filter(Boolean)
        return panel(path(files[i].path), body, summary.join(' · '))
      })
      .join('')
    return (
      header +
      intro +
      empty +
      matrix +
      comparisons +
      candidates(pr.toolSources, 'Source matches for tool calls and parameter fields') +
      hint(
        'Counts refer to definitions in each changed artifact. Model input and native requests are compared separately. Follow source matches to inspect dynamic changes.',
      )
    )
  }
  function persistedLink(ref, label) {
    const arrow = embedded ? '' : icon('arrow-right', 13)
    return to('file', label + arrow, ref.file, atLine(ref.side, ref.line), 'persistence')
  }
  function objectName(owner) {
    return owner.slice(owner.lastIndexOf('#') + 1)
  }
  function selectorText(selector) {
    return selector.includes('][') ? selector : selector.slice(1, -1)
  }
  function objectCard({ owner, variant, context, edits }) {
    const name = objectName(owner)
    const file = owner.includes('#') ? owner.slice(0, owner.lastIndexOf('#')) : ''
    const declaration = pr.declarations.find(d => {
      const f = files[d.source.file]
      const source = d.source.side === 'head' ? f.path : f.oldPath
      return file === source && (d.name === name || edits.some(e => d.name === name + '.' + e.member.name))
    })
    const source = declaration?.source
    const jump = source ? persistedLink(source, esc(file.split('/').at(-1)) + ':' + source.line) : ''
    function property(key, optional, type, op) {
      const marker = optional ? '?' : ''
      const sign = { add: '+', remove: '−' }[op] || ''
      const status = op === 'context' ? '<small>Unchanged</small>' : ''
      const text = /^[a-zA-Z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)
      return `<div class="property-line ${op}"><b>${sign}</b><code>${esc(text)}${marker}: ${tokens(type)}</code>${status}</div>`
    }
    const existing = context.map(p => property(p.name, p.optional, p.type, 'context'))
    const changes = edits.map(f => {
      const added = f.before === undefined
      return property(f.member.name, f.member.optional, added ? f.after : f.before, added ? 'add' : 'remove')
    })
    const tag = variant ? `<code class="variant">${esc(selectorText(variant))}</code>` : ''
    return `<section class="object-card">
      <div class="object-head">${icon('braces', 17)}<h3 title="${esc(owner)}">${code(name)}</h3>${tag}<span class="space"></span>${jump}</div>
      ${existing.join('')}${changes.join('')}
    </section>`
  }

  function eventCell(obj, matches) {
    if (!matches) return '<span class="event-empty muted">—</span>'
    const tags = unique(matches.map(f => f.member.selector))
    const value = tags.map(tag => tag ? code(selectorText(tag)) : count(matches.filter(f => !f.member.selector).length, 'path')).join(' ')
    return `<span class="event-cell"><small>${esc(objectName(obj.owner))}</small>${value}</span>`
  }

  function eventRow(root, objects) {
    const byObject = Map.groupBy(root.fields, f => f.member?.object)
    const name = root.name.replace(/^event:/, '')
    const decision = root.decision
      ? persistedLink(root.decision.source, esc(root.decision.value))
      : pill('No matching record')
    const listed = objects.length <= 2 ? objects : objects.filter(obj => byObject.has(obj.index))
    const cells = listed.map(obj => eventCell(obj, byObject.get(obj.index))).join('')
    const paths = listed.flatMap((obj) => {
      const hits = byObject.get(obj.index) || []
      return group(hits, f => f.path.slice(0, -f.member.name.length - 1)).map(([prefix, entries]) =>
        `<div class="event-path"><strong>${esc(objectName(obj.owner))}</strong>
          <span class="trail">${fieldPath(prefix)}<i>›</i><b>${entries.map(f => esc(f.member.name)).join(', ')}</b></span></div>`,
      )
    })
    const other = byObject.get(undefined) || []
    const digest = [root.before, root.after].map(s => s ? `<code title="${esc(s)}">${esc(s.slice(0, 12))}</code>` : '—').join(' → ')
    return `<details class="event-row"${other.length ? ' open' : ''}>
      <summary class="event-grid">
        <span class="event-name">${icon('chevron-right', 14)}${code(name)}</span>
        ${cells}<span class="event-decision">${decision}</span>
      </summary>
      <div class="event-body">${paths.join('')}${schemaFlow(other)}
        <div class="event-refs">${persistedLink(root.source, 'Inventory diff · L' + root.source.line)}<span>${digest}</span></div>
      </div>
    </details>`
  }

  function affectedRoots(roots, groups, pathCount) {
    if (!roots.length) return ''
    const events = roots.every(root => root.name.startsWith('event:'))
    const columns = groups.map(obj => code(objectName(obj.owner))).join('')
    const matrixView = groups.length === 1 || groups.length === 2 ? ' matrix-view' : ''
    return `<div class="impact-head"><h3>${events ? 'Affected events' : 'Changed roots'}</h3>
      <span>${count(roots.length, events ? 'event' : 'root')} · ${count(pathCount, 'field path')}</span></div>
      <div class="event-table${matrixView}" style="--owners:${groups.length}">
        <div class="event-grid event-heading"><span>${events ? 'Event' : 'Root'}</span>${columns}<span>Recorded decision</span></div>
        ${roots.map(root => eventRow(root, groups)).join('')}
      </div>`
  }

  function persistence() {
    const { total, roots, artifacts, storage, objects = [] } = pr.persistence
    const fields = roots.flatMap(root => root.fields)
    const byObject = Map.groupBy(fields, f => f.member?.object)
    const groups = objects.map((obj, index) => {
      const members = byObject.get(index)
      const edits = [...new Map(members.map(f => [f.member.name, f])).values()]
      return { ...obj, index, edits }
    }).sort((a, b) => b.edits.length - a.edits.length)
    const edits = groups.flatMap(obj => obj.edits)
    const onlyOptional = fields.every(f => f.member?.optional && f.before === undefined)
    const summary = onlyOptional && edits.length ? count(edits.length, 'optional field') + ' added' : count(roots.length, 'changed root')
    const header = heading('Persistence', total === undefined ? '' : summary)
    const cards = groups.length ? `<div class="object-cards">${groups.map(objectCard).join('')}</div>` : ''
    const inventory = total === undefined ? hint('No comparable Session inventory. Inspect storage and projection matches separately.') : ''
    const meta = total === undefined ? '' : caption(count(total, 'root') + ' at head', count(roots.filter(r => r.decision).length, 'matched decision'))
    return header + inventory + cards + affectedRoots(roots, groups, fields.length) +
      candidates(storage, 'Storage domains and projection source') +
      (artifacts.length ? more('Persistence files · ' + artifacts.length, meta + fileRows(artifacts)) : '')
  }

  // The index and reading column have the same order. Keep both mounted for
  // in-page jumps so folder state, expanded evidence and keyboard focus survive.
  function followIndex(rail) {
    const entries = rail.previousElementSibling.children
    const links = [...rail.querySelectorAll('.tree-file, .item')]
    const positions = new Map(links.map((a, i) => [a.getAttribute('href'), i]))
    const prev = rail.querySelector('[rel="prev"]')
    const next = rail.querySelector('[rel="next"]')
    const header = app.querySelector('header')
    const treeHeader = rail.querySelector('.tree-header')
    const toggle = app.querySelector('#show-copies')
    const order = links.map((_, i) => i)
    let shown = order
    function refreshVisible() {
      entries[shown.at(-1)].classList.remove('last-shown')
      shown = order.filter(i => !entries[i].hidden)
      if (shown.length > 1) entries[shown.at(-1)].classList.add('last-shown')
    }
    if (toggle) {
      const copies = duplicates(filesInGroup(view)).map(i => positions.get(route(view, i)))
      function update() {
        for (const i of copies) entries[i].hidden = !toggle.checked
        refreshVisible()
      }
      toggle.onchange = () => {
        update()
        track()
      }
      update()
    }
    let current
    function neighbor(button, link) {
      if (!button) return
      if (link) button.setAttribute('href', link.getAttribute('href'))
      else button.removeAttribute('href')
    }
    function select(i) {
      const link = links[i]
      if (current === link) return
      current?.classList.remove('current')
      current?.removeAttribute('aria-current')
      current = link
      link.classList.add('current')
      link.setAttribute('aria-current', 'location')
      neighbor(prev, links[i - 1])
      neighbor(next, links[i + 1])
      for (const folder of rail.querySelectorAll('.contains-current')) folder.classList.remove('contains-current')
      let visible = link
      for (let folder = link.closest('details'); folder; folder = folder.parentElement.closest('details')) {
        folder.classList.add('contains-current')
        if (!folder.open) visible = folder
      }
      // Scroll only the index, even in browsers without scrollIntoView's container option.
      const item = visible.getBoundingClientRect()
      const bounds = rail.getBoundingClientRect()
      const top = treeHeader?.getBoundingClientRect().bottom ?? bounds.top
      if (item.top < top) rail.scrollTop += item.top - top
      else if (item.bottom > bounds.bottom) rail.scrollTop += item.bottom - bounds.bottom
    }
    function track() {
      // Only read the sections needed to locate the sticky file header.
      const top = header.offsetHeight + 12
      let low = 0, high = shown.length
      while (high - low > 1) {
        const mid = Math.floor((low + high) / 2)
        if (entries[shown[mid]].getBoundingClientRect().top <= top) low = mid
        else high = mid
      }
      select(shown[low])
    }
    function jump(hash) {
      const i = positions.get(hash)
      if (i === undefined) return false
      if (entries[i].hidden) {
        entries[i].hidden = false
        refreshVisible()
        toggle.checked = shown.length === order.length
        toggle.indeterminate = !toggle.checked
      }
      for (let folder = links[i].closest('details'); folder; folder = folder.parentElement.closest('details'))
        folder.open = true
      select(i)
      entries[i].scrollIntoView({ block: 'start' })
      return true
    }
    return { track, jump }
  }

  let reading
  function render(event) {
    if (reading?.jump(location.hash)) return
    const restoreFocus = Boolean(event)
    const reviewerFocused = document.activeElement?.id === 'reviewer'
    const previous = app.querySelector('.file-tree')
    if (previous) {
      const closed = [...previous.querySelectorAll('details:not([open])')].map(dir => dir.dataset.path)
      folded.set(previous.dataset.view, new Set(closed))
    }
    const [fragment, query] = location.hash.slice(1).split('?')
    const parts = fragment.split('/').map(decodeURIComponent)
    const report =
      data.reports.find((r) => r.pull.number === Number(parts[0])) ||
      data.reports.find((r) => r.pull.number === data.initial)
    const reviewer = new URLSearchParams(query).get('reviewer')
    selectReport(report, filePage(parts[1]) ? reviewer : '')
    view = parts[1] === 'file' ? 'all' : parts[1] || initial()
    arg = parts[2] || ''
    sub = parts[3] || ''
    returnIndex = parts[4]
    const pages = {
      api,
      tools,
      persistence,
      repeat,
      replace: substitutions,
      titles: testTitles,
      dependencies,
    }
    let content
    if (!files.length) content = hint('This comparison contains no changed files.')
    else if (Object.hasOwn(pages, view)) content = pages[view]()
    else if (Object.hasOwn(roleNames, view)) content = filesView()
    else content = hint('Unknown view. Choose a filter to continue.')
    const messages = pr.notices.filter((n) =>
      ['git', 'encoding', 'sources', view].includes(n.scope) &&
      (!scope.value || n.file === undefined || scope.files.includes(n.file)))
    const alerts = messages.map(analysisNotice).join('')
    const title = `<header><div class="brand">${icon('git-pull-request', 20)}</div><b>Review workbench</b><i>/</i><span>Code review</span><div class="space"></div><button id="search">${icon('search')} Find a file <kbd>/</kbd></button>${outbound(repository + '/pull/' + pull.number + '/files', 'GitHub')}</header>`
    app.innerHTML =
      title +
      `<div class="layout">${side()}<main>${banner()}${alerts}${content}</main></div>
    <dialog id="picker" aria-label="Find a file" closedby="any"><div class="search">${icon('search')}<input placeholder="Filter changed paths" aria-label="Filter changed paths"><button aria-label="Close">${icon('x')}</button></div><div id="matches"></div></dialog>`
    const picker = document.getElementById('reviewer')
    const empty = document.getElementById('show-empty')
    if (empty) {
      const sync = () => {
        showEmpty = empty.checked
        for (const link of empty.closest('nav').querySelectorAll('.empty')) link.hidden = !showEmpty
      }
      empty.onchange = sync
      sync()
    }
    if (picker) picker.onchange = () => {
      location.hash = '#' + pull.number + '/all' + reviewerQuery(picker.value)
    }
    const dialog = document.getElementById('picker')
    const input = dialog.querySelector('input')
    input.oninput = () => {
      const q = input.value.toLowerCase().trim()
      const ids = scope.files.filter(i => (files[i].path + ' ' + files[i].oldPath).toLowerCase().includes(q))
      const label = scope.value ? esc(scope.label) : ''
      document.getElementById('matches').innerHTML = caption(count(ids.length, 'file'), label) + fileRows(ids)
    }
    input.onkeydown = (e) => {
      if (e.key === 'Enter') dialog.querySelector('a')?.click()
    }
    dialog.onclick = e => {
      if (e.target !== dialog) return
      const rect = dialog.getBoundingClientRect()
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
        dialog.close()
    }
    dialog.querySelector('button').onclick = () => dialog.close()
    document.getElementById('search').onclick = () => {
      dialog.showModal()
      input.focus()
      input.oninput()
    }
    document.title = `#${pull.number} · ${scopedTitle(names[view] || 'Diff')} · Review workbench`
    const focus = document.querySelector('.sought')
    const backToApi = view === 'api' && sub !== ''
    const decl = backToApi ? document.getElementById('decl-' + sub) : null
    const rail = app.querySelector('.rail')
    reading = rail && followIndex(rail)
    const copy = view === 'repeat' && sub && document.getElementById('patch-' + sub)
    if (restoreFocus) {
      const target = focus || decl || (reviewerFocused && picker) || app.querySelector('main h2') || app.querySelector('main h1')
      if (target) {
        if (target !== picker) target.tabIndex = -1
        target.focus({ preventScroll: true })
      }
    }
    if (!arg || !reading?.jump(route(view, arg))) window.scrollTo(0, 0)
    // Center deep lines, but never scroll back into the preceding file.
    if (focus) window.scrollBy(0, Math.max(0, focus.getBoundingClientRect().top - innerHeight / 2))
    else if (decl || copy) (decl || copy).scrollIntoView({ block: 'start' })
    reading?.track()
  }
  // GitHub may render only document markup. Native controls keep every review group readable there.
  function embeddedReview() {
    selectReport(data.reports[0], '')
    const panes = []
    function pane(key, body, members) {
      if (body) panes.push({ key, body, members })
    }
    function context(src) {
      const f = files[src.file]
      if (!src.line) return gotoRef(src, 'Open source')
      for (const h of f.hunks) {
        const rows = lines(h)
        const pos = rows.findIndex((r) => r[src.side] === src.line)
        if (pos < 0) continue
        const excerpt = rows.slice(Math.max(0, pos - 3), pos + 5)
        return excerpt.map((l) => row(l, atLine(src.side, src.line))).join('')
      }
      return hint('See the full patch under ' + roleNames[f.role] + '.')
    }
    function inlineDeclaration(r) {
      const side = r.source
      return `<div class="decl"><div class="rowtitle">${tagFor(r)}${code(r.name)}</div>${signature(r)}${more('View context · L' + side.line, context(side))}</div>`
    }
    // Without scripts the same tree opens each file's evidence in place.
    function previewTree(indices, metric, content, audience) {
      if (!indices.length) return ''
      const rows = treeRows(indices, (i, name, members) => {
        const label = `<span class="tree-name" title="${esc(files[i].path)}">${name}</span>`
        return more(label + ' ' + metric(i), content(i), true, members)
      }, audience)
      return '<div class="preview-tree">' + rows + '</div>'
    }
    const sources = new Map(byCount(pr.declarations, r => r.source.file))
    const sourceIds = [...sources.keys()]
    pane('api', generatedEntries() + previewTree(
      sourceIds,
      i => count(sources.get(i).length, 'declaration'),
      i => sources.get(i).map(inlineDeclaration).join(''),
    ))
    if (pr.tools.length || pr.toolSources.length) pane('tools', tools())
    if (pr.persistence.artifacts.length || pr.persistence.storage.length) pane('persistence', persistence())
    if (pr.dependencies.length) {
      pane(
        'dependencies',
        columns(
          pr.dependencies.map((r) => [
            esc(r.package),
            code(r.name),
            code(r.section),
            val(r.before),
            val(r.after),
          ]),
          ['Consumer', 'Dependency', 'Section', 'Base', 'Head'],
        ),
      )
    }
    pane('repeat', pr.repeated.map((ids, i) => {
      const tree = indices => previewTree(indices, j => fullText(files[j]), inlinePatch)
      return more('Group ' + (i + 1) + ' · ' + count(ids.length, 'file'),
        tree([ids[0]]) + more(copyLabel(ids.length - 1), tree(ids.slice(1))), true)
    }).join(''))
    if (pr.replacements.length) pane('replace', substitutions())
    const titles = new Map(titleGroups())
    pane('titles', previewTree(
      [...titles.keys()],
      i => count(titles.get(i).length, 'title'),
      i => titles.get(i).map(t => more(tagForTitle(t) + ' ' + esc(t.title), context(t.source))).join(''),
    ))
    function inlinePatch(i) {
      const f = files[i]
      const raw = f.hunks
        .map((h) => {
          const prefix = `@@ −${h.oldStart} +${h.newStart} ${h.context}`
          const rows = h.lines.map((l) =>
            ({ '+': 'after', '-': 'before' })[l[0]] || '',
          )
          let body = ''
          for (let start = 0, end = 0; start < rows.length; start = end) {
            while (end < rows.length && rows[end] === rows[start]) end++
            body += `<pre class="${rows[start]}">${esc(h.lines.slice(start, end).join('\n'))}</pre>`
          }
          return `<div class="hunk">${code(prefix)}</div>${body}`
        })
        .join('')
      const meta = [...(f.oldPath === f.path ? [] : ['From ' + f.oldPath]), ...f.metadata]
      return previewSvg(f, (meta.length ? `<pre>${esc(meta.join('\n'))}</pre>` : '') + raw)
    }
    // File groups share one copy of each patch, including files with several reviewers.
    const reviewers = pr.reviewers ? scopes : []
    const byFile = files.map(() => [])
    const copyCounts = new Map()
    for (const s of scopes) {
      const copies = new Set(duplicates(s.files))
      if (copies.size) copyCounts.set(s.id, copies.size)
      for (const i of s.files) {
        byFile[i].push(s.id)
        if (!copies.has(i)) byFile[i].push(s.id + '-first')
      }
    }
    for (const key of Object.keys(roleNames)) {
      if (key === 'all') continue
      const ids = filesInGroup(key)
      const copies = duplicates(ids)
      if (copies.length) copyCounts.set('tab-' + key, copies.length)
      const audience = pr.reviewers || copies.length ? { byFile, members: new Set() } : undefined
      const tree = previewTree(ids, i => fullText(files[i]), inlinePatch, audience)
      pane(key, tree, audience?.members)
    }
    const views = panes.map(({ key }) => ({ id: 'tab-' + key, label: names[key], size: stats[key], key }))
    if (!pr.reviewers && files.length)
      views.unshift({ id: 'tab-all', label: names.all, size: files.length, key: 'all' })
    const filters = reviewers.map(({ id, label, files }) => ({ id, label, size: files.length }))
    const controls = [...filters, ...views]
    const selected = views.find(x => x.key === initial()) ?? controls[0]
    const radios = controls.map(({ id, key }) =>
      `<input class="tab-control${key || id === 'reviewer-all' ? '' : ' reviewer-control'}" id="${id}" type="radio" name="surface" value="${key ?? id}" ${selected.id === id ? 'checked' : ''}>`,
    ).join('')
    function tabs(choices, title, style) {
      const labels = choices.map(({ id, label, size }) =>
        `<label for="${id}">${esc(label)} <small>${format(size)}</small></label>`,
      ).join('')
      const prefix = title ? `<span>${title}</span>` : ''
      return `<div class="tabs ${style}">${prefix}${labels}</div>`
    }
    const picker = filters.length ? tabs(filters, 'Reviewer', 'reviewer-tabs') : ''
    const sections = tabs(views, filters.length ? 'Entire PR' : '', 'report-tabs')
    let contents = panes.map(({ key, body, members }) =>
      `<section class="page-${key}${filePage(key) ? ' page-all' : ''}"${reviewerAttribute(members)}>${body}</section>`,
    ).join('')
    const empty = filters.filter(s => !s.size).map(s => s.id)
    if (empty.length) contents += `<section${reviewerAttribute(empty)}>${hint('No files in this selection.')}</section>`
    if (!pr.reviewers && pr.repeated.length) copyCounts.set('tab-all', copyCounts.get('reviewer-all'))
    const copyLabels = controls.filter(({ id }) => copyCounts.has(id)).map(({ id }) =>
      `<label for="preview-copies" class="copies-${id}">${copyLabel(copyCounts.get(id))}</label>`,
    ).join('')
    const copyToggle = copyLabels && '<input type="checkbox" id="preview-copies">' + copyLabels
    const styles = controls.map(({ id, key }) => {
      const radio = '#' + id
      const label = '.tabs label[for="' + id + '"]'
      const member = `[data-reviewers~="${id}"]`
      const target = key ? '.page-' + key : member
      let rules = `${radio}:checked ~ ${target}{display:block}
        ${radio}:checked ~ ${label}{background:var(--blue);color:white;font-weight:500}
        ${radio}:focus-visible ~ ${label}{outline:2px solid var(--blue);outline-offset:1px}`
      if (!key) rules += `${radio}:checked ~ section ${member}{display:block}`
      if (copyCounts.has(id)) {
        const primary = (key ? 'reviewer-all' : id) + '-first'
        rules += `${radio}:checked ~ #preview-copies,${radio}:checked ~ .copies-${id}{display:inline-block}
          ${radio}:checked ~ #preview-copies:not(:checked) ~ section [data-reviewers]:not([data-reviewers~="${primary}"]){display:none}`
      }
      return rules
    }).join('')
    const alerts = pr.notices.map(analysisNotice).join('')
    return `<main data-workbench-preview class="embedded"><style>@supports selector(input:checked ~ section){.embedded>section{display:none}${styles}}</style>${banner()}${radios}${picker}${sections}${copyToggle}${alerts}${contents || hint('No changed files.')}</main>`
  }

  if (embedded) return embeddedReview()
  const app = document.querySelector('#app')

  window.addEventListener('hashchange', render)
  window.addEventListener('scroll', () => reading?.track())
  window.addEventListener('resize', () => reading?.track())
  window.addEventListener('keydown', (e) => {
    if (
      e.key === '/' &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.target.closest('dialog,input,textarea,select')
    ) {
      e.preventDefault()
      document.getElementById('search').click()
    }
  })
  window.addEventListener('click', (e) => {
    const toggle = e.target.closest('button[data-expand]')
    if (toggle) {
      const rail = toggle.closest('.file-tree')
      for (const folder of rail.querySelectorAll('details')) folder.open = toggle.dataset.expand === 'true'
      rail.scrollTop = 0
      return
    }
    const a = e.target.closest('a')
    if (a?.getAttribute('href')?.startsWith('#')) {
      document.getElementById('picker')?.close()
      // In a srcdoc frame, a bare fragment resolves against the embedding page's URL.
      // Set the frame's own hash so the report stays loaded.
      const hash = a.getAttribute('href')
      e.preventDefault()
      if (hash === location.hash) render(e)
      else location.hash = hash
    }
  })
  render()
}
