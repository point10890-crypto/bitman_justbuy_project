const copy = document.querySelector('#copy-link')
const feedback = document.querySelector('#copy-status')
const canonical = document.querySelector('link[rel="canonical"]').href

if (navigator.clipboard?.writeText) {
  copy.hidden = false
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(canonical)
      feedback.textContent = '가이드 링크를 복사했습니다.'
    } catch {
      feedback.textContent = '이 주소를 복사해 주세요. ' + canonical
    }
  })

  // Leave plain, selectable examples when the Clipboard API is unavailable.
  for (const term of document.querySelectorAll('dl.examples > dt')) {
    const query = term.textContent.trim()
    const label = document.createElement('span')
    label.textContent = query
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'copy-query'
    button.setAttribute('aria-label', query + ' 문장 복사')
    button.setAttribute('aria-live', 'polite')
    button.textContent = '문장 복사'
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(query)
        button.textContent = '복사 완료'
      } catch {
        button.textContent = '문장을 선택해 복사하세요'
      }
    })
    term.replaceChildren(label, button)
  }
}
