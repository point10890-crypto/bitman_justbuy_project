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
}
