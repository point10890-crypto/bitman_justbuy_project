export type LiveFormula = 'eight-signal' | 'riemann'

// Carry only the name of a live strategy through login. A replay requires its
// own explicit action, and arbitrary redirect URLs never enter this flow.
function liveFormula(search: string): LiveFormula | undefined {
  const params = new URLSearchParams(search)
  const [id, duplicate] = params.getAll('formula')
  if (duplicate !== undefined || params.has('plan') || params.has('renewal')) return
  if (id === 'eight-signal' || id === 'riemann') return id
}

type Destination = Pick<Location, 'pathname' | 'search' | 'hash'>

export function linkedFormula(location: Destination) {
  if (location.pathname === '/' && location.hash === '#formula-agent') return liveFormula(location.search)
}

export function formulaLogin(location: Destination) {
  const id = linkedFormula(location)
  return id && `/login?formula=${id}`
}

export function formulaHome(search: string) {
  const id = liveFormula(search)
  return id ? `/?formula=${id}#formula-agent` : '/'
}
