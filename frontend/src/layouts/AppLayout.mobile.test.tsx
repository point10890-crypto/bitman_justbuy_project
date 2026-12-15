// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import AppLayout from './AppLayout'
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: {role:'ADMIN'}, logout:vi.fn() }) }))
vi.mock('../hooks/useMarketData', () => ({ useMarketData: () => ({data:[],refresh:vi.fn()}) }))
vi.mock('../hooks/useMainConditions', () => ({ useMainConditions: () => ({data:null,refetch:vi.fn()}) }))
vi.mock('../components/app/PWAInstallPrompt', () => ({ PWAInstallPrompt: () => null }))
afterEach(cleanup)

function CurrentHash() {
  return <p>{useLocation().hash}</p>
}

it('opens pullback separately from swing in both the mobile menu and main navigation', () => {
  render(<MemoryRouter initialEntries={['/my']}>
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/my" element={<p>계정 본문</p>} />
        <Route path="/" element={<CurrentHash />} />
      </Route>
    </Routes>
  </MemoryRouter>)

  const sections = ['단타', '스윙', '눌림목 반등', '주도주', '테마주', '종가매매']
  const mobile = within(screen.getByRole('navigation', { name: '모바일 주요 메뉴' }))
  const desktop = within(screen.getByRole('navigation', { name: '주요 메뉴' }))
  expect(desktop.getAllByRole('button').slice(1, 7).map(button => button.textContent)).toEqual(sections)
  fireEvent.click(mobile.getByRole('button', { name: '더보기' }))
  const menu = within(screen.getByRole('menu'))
  expect(menu.getAllByRole('menuitem').slice(2, 8).map(button => button.querySelector('strong')?.textContent)).toEqual(sections)
  fireEvent.click(menu.getByRole('menuitem', { name: /눌림목 반등/ }))
  expect(screen.getByText('#pullback')).toBeTruthy()
  expect(screen.queryByRole('menu')).toBeNull()
  expect(mobile.getByRole('button', { name: '조건검색' }).getAttribute('aria-current')).toBe('page')
  const pullback = desktop.getByRole('button', { name: '눌림목 반등' })
  expect(pullback.getAttribute('aria-current')).toBe('page')
  fireEvent.click(desktop.getByRole('button', { name: '스윙' }))
  expect(screen.getByText('#swing')).toBeTruthy()
  expect(pullback.getAttribute('aria-current')).toBeNull()
  fireEvent.click(pullback)
  expect(screen.getByText('#pullback')).toBeTruthy()
})

it('offers five mobile destinations and keeps admin in the more menu', () => {
  render(<MemoryRouter><Routes><Route element={<AppLayout/>}><Route path="/" element={<p>홈 본문</p>}/><Route path="/my" element={<p>계정 본문</p>}/></Route></Routes></MemoryRouter>)
  const nav = within(screen.getByRole('navigation', {name:'모바일 주요 메뉴'}))
  expect(nav.getAllByRole('button').map(b => b.textContent)).toEqual(['홈','조건검색','알림','마이','더보기'])
  fireEvent.click(nav.getByRole('button',{name:'더보기'}))
  expect(screen.getByRole('menuitem',{name:/ADMIN/})).toBeTruthy()
  fireEvent.keyDown(window,{key:'Escape'})
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.click(nav.getByRole('button',{name:'마이'}))
  expect(screen.getByText('계정 본문')).toBeTruthy()
})

it('scrolls back to the card when the same shortcut is clicked twice', () => {
  vi.useFakeTimers()
  try {
    render(<MemoryRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route path="/" element={<><Link to="/#pullback">일봉 바로가기</Link><div id="pullback">일봉 결과</div></>} />
        </Route>
      </Routes>
    </MemoryRouter>)
    const scroll = vi.fn()
    screen.getByText('일봉 결과').scrollIntoView = scroll
    const shortcut = screen.getByRole('link', { name: '일봉 바로가기' })
    for (const count of [1, 2]) {
      fireEvent.click(shortcut)
      vi.advanceTimersByTime(100)
      expect(scroll).toHaveBeenCalledTimes(count)
    }
  } finally {
    vi.useRealTimers()
  }
})
