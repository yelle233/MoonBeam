module.exports = {
  async onload(ctx) {
    let config = await ctx.storage.get()

    // 1. Custom popover action: summarize / extract flashcards from selected text via secure AI proxy
    ctx.registerPopoverAction({
      id: 'make-flashcard',
      label: '制卡',
      badge: '卡',
      when: (input) => input.kind === 'text' && input.quote.length > 0,
      async onTrigger(input) {
        const res = await ctx.ai.complete(
          `请将以下阅读摘录提炼成一张简洁的中英对照记忆卡片（正面问题 + 背面核心解答 + 关键术语）：\n\n「${input.quote}」`,
          {
            systemPrompt: '你是月光插件提供的学习制卡助手，输出精炼清晰的 Markdown 卡片。',
            useFastModel: config.useFastModel !== false
          }
        )
        if (!res.ok) {
          return {
            title: '制卡失败',
            markdown: `> 当前无法调用 AI 制卡（${res.error || '未知错误'}），你仍可手动摘录：\n\n- **原句**：${input.quote}`
          }
        }
        return {
          title: '记忆卡片',
          markdown: res.text || ''
        }
      }
    })

    // 2. Markdown preprocessor hook: convert "::note ... ::" blocks into callout syntax
    ctx.registerMarkdownPreprocessor((md) => {
      return md.replace(/^:::companion\s+([^\n]+)\n([\s\S]*?)^:::/gm, (_m, title, body) => {
        const quoted = String(body)
          .trim()
          .split(/\r?\n/)
          .map((line) => `> ${line}`)
          .join('\n')
        return `> [!tip] ${String(title).trim()}\n${quoted}`
      })
    })

    // 3. Custom fenced code block renderer: ```flashcard
    ctx.registerCodeBlockRenderer({
      lang: 'flashcard',
      render(code) {
        const lines = String(code).trim().split(/\r?\n/)
        const q = lines[0] || '问题'
        const a = lines.slice(1).join('\n') || '答案'
        return `<div class="mb-companion-flashcard"><div class="mb-companion-q">${ctx.utils.escapeHtml(q)}</div><div class="mb-companion-a">${ctx.utils.escapeHtml(a)}</div></div>`
      }
    })

    // 4. Right drawer panel: document reading stats & command launcher
    ctx.registerPanel({
      id: 'stats-panel',
      title: '伴读插件',
      placement: 'right-drawer',
      render(container, host) {
        const doc = host.getActiveDoc()
        const notes = host.getNotes()
        container.innerHTML = ''
        const card = document.createElement('div')
        card.className = 'mb-companion-panel-card'
        card.innerHTML = `
          <h4>伴读统计概览</h4>
          <p>当前文档：<strong>${ctx.utils.escapeHtml(doc ? doc.title : '未打开')}</strong></p>
          <p>累计笔记：<strong>${notes.length}</strong> 条</p>
          <p>阅读进度：<strong>${doc && doc.readingPercent != null ? Math.round(doc.readingPercent) : 0}%</strong></p>
        `
        const btn = document.createElement('button')
        btn.className = 'btn-secondary btn-sm'
        btn.textContent = '统计摘要提示'
        btn.onclick = () => {
          host.showToast(`当前共有 ${notes.length} 条笔记`)
        }
        card.appendChild(btn)
        container.appendChild(card)
      }
    })

    ctx.registerPanel({
      id: 'flashcard-settings',
      title: '制卡设置',
      placement: 'settings',
      render(container) {
        const form = document.createElement('form')
        form.className = 'mb-companion-panel-card'
        const useFastModel = document.createElement('input')
        useFastModel.type = 'checkbox'
        useFastModel.checked = config.useFastModel !== false
        const label = document.createElement('label')
        label.append(useFastModel, ' 制卡时使用快速模型')

        const save = document.createElement('button')
        save.type = 'submit'
        save.className = 'btn-secondary btn-sm'
        save.textContent = '保存插件设置'
        const status = document.createElement('p')
        status.setAttribute('role', 'status')
        form.append(label, save, status)
        container.appendChild(form)

        form.onsubmit = async (event) => {
          event.preventDefault()
          if (save.disabled) return
          save.disabled = true
          useFastModel.disabled = true
          const next = { ...config, useFastModel: useFastModel.checked }
          try {
            await ctx.storage.set(next)
            config = next
            status.textContent = '已保存'
          } catch {
            status.textContent = '保存失败，请重试'
          } finally {
            save.disabled = false
            useFastModel.disabled = false
          }
        }
      }
    })

    // 5. Custom note exporter: Anki / JSON structured export
    ctx.registerNoteExporter({
      id: 'anki-tsv',
      label: '导出为 Anki 制卡 TSV',
      extension: 'tsv',
      format({ doc, notes }) {
        const esc = (s) => String(s || '').replace(/\t|\r?\n/g, ' ').trim()
        return notes
          .map((n) => `${esc(n.quoteText || doc.title)}\t${esc(n.contentMd)}`)
          .join('\n')
      }
    })

    // 6. Command registration
    ctx.registerCommand({
      id: 'ping',
      title: '显示伴读插件当前状态',
      run(host) {
        const doc = host.getActiveDoc()
        host.showToast(doc ? `正在伴读《${doc.title}》` : '当前位于书架视图')
      }
    })
  }
}
