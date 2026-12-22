// A page that keeps its data in the browser, like the real small apps do.
const input = document.querySelector('#note')
const saved = document.querySelector('#saved')
const show = () => {
  saved.textContent = `Đã lưu: ${localStorage.getItem('note') ?? ''}`
}
input.addEventListener('change', () => {
  localStorage.setItem('note', input.value)
  show()
})
show()
