import React from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { AuthProvider, useAuth } from './lib/AuthContext'

// Pages
import Login from './pages/Login'
import AccessDenied from './pages/AccessDenied'

// Components
import Layout from './components/Layout'
import { FEATURE_FLAGS } from './lib/featureFlags'
import { lazyPage } from './lib/lazyPage'

// Pages load on first visit (their own file each), so opening one page no longer downloads all of them.
const Dashboard = lazyPage(() => import('./pages/Dashboard'))
const PurchasedItems = lazyPage(() => import('./pages/PurchasedItems'))
const BuyListIntake = lazyPage(() => import('./pages/BuyListIntake'))
const IntakeToMaster = lazyPage(() => import('./pages/IntakeToMaster'))
const MovedInventory = lazyPage(() => import('./pages/MovedInventory'))
const OnlineOrders = lazyPage(() => import('./pages/OnlineOrders'))
const BreakBox = lazyPage(() => import('./pages/BreakBox'))
const SendToGrading = lazyPage(() => import('./pages/SendToGrading'))
const StorefrontSale = lazyPage(() => import('./pages/StorefrontSale'))
const Returns = lazyPage(() => import('./pages/Returns'))
const WeOwe = lazyPage(() => import('./pages/WeOwe'))
const BusinessExpenses = lazyPage(() => import('./pages/BusinessExpenses'))
const ViewInventory = lazyPage(() => import('./pages/ViewInventory'))
const HighValueTracking = lazyPage(() => import('./pages/HighValueTracking'))
const AddProduct = lazyPage(() => import('./pages/AddProduct'))
const Reports = lazyPage(() => import('./pages/Reports'))
const StreamCounts = lazyPage(() => import('./pages/StreamCounts'))
const InventoryAudit = lazyPage(() => import('./pages/InventoryAudit'))
const PlatformSales = lazyPage(() => import('./pages/PlatformSales'))
const ProductMapping = lazyPage(() => import('./pages/ProductMapping'))
const ProductBarcodes = lazyPage(() => import('./pages/ProductBarcodes'))
const UserManagement = lazyPage(() => import('./pages/UserManagement'))
const Turnover = lazyPage(() => import('./pages/Turnover'))
const ExecutiveReport = lazyPage(() => import('./pages/ExecutiveReport'))
const WeeklyUsage = lazyPage(() => import('./pages/WeeklyUsage'))
const Audit = lazyPage(() => import('./pages/Audit'))
const StorefrontImport = lazyPage(() => import('./pages/StorefrontImport'))
const StreamSessions = lazyPage(() => import('./pages/StreamSessions'))
const AuditHistory = lazyPage(() => import('./pages/AuditHistory'))
const SinglesInventory = lazyPage(() => import('./pages/SinglesInventory'))
const AddSingle = lazyPage(() => import('./pages/AddSingle'))
const SinglesScan = lazyPage(() => import('./pages/SinglesScan'))
const BulkAddSingles = lazyPage(() => import('./pages/BulkAddSingles'))
const SinglesLog = lazyPage(() => import('./pages/SinglesLog'))
const SlabsInventory = lazyPage(() => import('./pages/SlabsInventory'))
const SlabsScan = lazyPage(() => import('./pages/SlabsScan'))
const Inventory = lazyPage(() => import('./pages/Inventory'))
const CardsScan = lazyPage(() => import('./pages/CardsScan'))
const CardsLog = lazyPage(() => import('./pages/CardsLog'))
const CardsAudit = lazyPage(() => import('./pages/CardsAudit'))
const StockCheck = lazyPage(() => import('./pages/StockCheck'))
const Grading = lazyPage(() => import('./pages/Grading'))
const SinglesView = lazyPage(() => import('./pages/SinglesView'))
const ShowReconcile = lazyPage(() => import('./pages/ShowReconcile'))
const JapanInventory = lazyPage(() => import('./pages/JapanInventory'))
const JapanAcquisitions = lazyPage(() => import('./pages/JapanAcquisitions'))
const JapanStreamSales = lazyPage(() => import('./pages/JapanStreamSales'))
const JapanLocalSales = lazyPage(() => import('./pages/JapanLocalSales'))
const JapanShipments = lazyPage(() => import('./pages/JapanShipments'))
const JapanLog = lazyPage(() => import('./pages/JapanLog'))
const JapanAddProduct = lazyPage(() => import('./pages/JapanAddProduct'))
const ChinaAcquisitions = lazyPage(() => import('./pages/ChinaAcquisitions'))
const FxTransfers = lazyPage(() => import('./pages/FxTransfers'))

// Protected Route wrapper
function ProtectedRoute({ children, path }) {
  const { user, loading, hasAccess } = useAuth()
  const location = useLocation()

  if (loading) {
    return (
      <div className="min-h-screen bg-vault-darker flex items-center justify-center">
        <div className="spinner"></div>
      </div>
    )
  }

  if (!user) {
    return <Login />
  }

  if (!hasAccess(path)) {
    // Special case: user lands on "/" but doesn't have Dashboard access.
    // Without this, restricted-role users (e.g. Streamer with only
    // /stream-counts) would hit Access Denied immediately after login
    // and have no obvious way out. Redirect them to whatever page they
    // CAN access. If they have zero allowed pages, fall through to
    // Access Denied (which shows a Logout escape hatch).
    if (path === '/') {
      const fallback = (user.allowed_pages || []).find(p => p !== '/')
      if (fallback) {
        return <Navigate to={fallback} replace />
      }
    }
    return <AccessDenied />
  }

  return children
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/access-denied" element={<AccessDenied />} />
      <Route path="/" element={
        <ProtectedRoute path="/"><Layout><Dashboard /></Layout></ProtectedRoute>
      } />
      <Route path="/inventory-audit" element={
        <ProtectedRoute path="/inventory-audit"><Layout><InventoryAudit /></Layout></ProtectedRoute>
      } />
      <Route path="/stream-counts" element={
        <ProtectedRoute path="/stream-counts"><Layout><StreamCounts /></Layout></ProtectedRoute>
      } />
      <Route path="/platform-sales" element={
        <ProtectedRoute path="/platform-sales"><Layout><PlatformSales /></Layout></ProtectedRoute>
      } />
      <Route path="/purchased-items" element={
        <ProtectedRoute path="/purchased-items"><Layout><PurchasedItems /></Layout></ProtectedRoute>
      } />
      <Route path="/intake" element={
        <ProtectedRoute path="/intake"><Layout><IntakeToMaster /></Layout></ProtectedRoute>
      } />
      <Route path="/buy-list" element={
        <ProtectedRoute path="/buy-list"><Layout><BuyListIntake /></Layout></ProtectedRoute>
      } />
      <Route path="/move-inventory" element={
        <ProtectedRoute path="/move-inventory"><Layout><MovedInventory /></Layout></ProtectedRoute>
      } />
      <Route path="/online-orders" element={
        <ProtectedRoute path="/online-orders"><Layout><OnlineOrders /></Layout></ProtectedRoute>
      } />
      <Route path="/break-box" element={
        <ProtectedRoute path="/break-box"><Layout><BreakBox /></Layout></ProtectedRoute>
      } />
      <Route path="/grading" element={
        <ProtectedRoute path="/grading"><Layout><SendToGrading /></Layout></ProtectedRoute>
      } />
      <Route path="/storefront-sale" element={
        <ProtectedRoute path="/storefront-sale"><Layout><StorefrontSale /></Layout></ProtectedRoute>
      } />
      <Route path="/we-owe" element={
        <ProtectedRoute path="/we-owe"><Layout><WeOwe /></Layout></ProtectedRoute>
      } />
      <Route path="/returns" element={
        <ProtectedRoute path="/returns"><Layout><Returns /></Layout></ProtectedRoute>
      } />
      <Route path="/expenses" element={
        <ProtectedRoute path="/expenses"><Layout><BusinessExpenses /></Layout></ProtectedRoute>
      } />
      <Route path="/inventory" element={
        <ProtectedRoute path="/inventory"><Layout><ViewInventory /></Layout></ProtectedRoute>
      } />
      <Route path="/high-value" element={
        <ProtectedRoute path="/high-value"><Layout><HighValueTracking /></Layout></ProtectedRoute>
      } />
      <Route path="/add-product" element={
        <ProtectedRoute path="/add-product"><Layout><AddProduct /></Layout></ProtectedRoute>
      } />
      <Route path="/reports" element={
        <ProtectedRoute path="/reports"><Layout><Reports /></Layout></ProtectedRoute>
      } />
      <Route path="/turnover" element={
        <ProtectedRoute path="/turnover"><Layout><Turnover /></Layout></ProtectedRoute>
      } />
      <Route path="/weekly-usage" element={
        <ProtectedRoute path="/weekly-usage"><Layout><WeeklyUsage /></Layout></ProtectedRoute>
      } />
      <Route path="/executive-report" element={
        <ProtectedRoute path="/executive-report"><Layout><ExecutiveReport /></Layout></ProtectedRoute>
      } />
      <Route path="/product-mapping" element={
        <ProtectedRoute path="/product-mapping"><Layout><ProductMapping /></Layout></ProtectedRoute>
      } />
      <Route path="/product-barcodes" element={
        <ProtectedRoute path="/product-barcodes"><Layout><ProductBarcodes /></Layout></ProtectedRoute>
      } />
      <Route path="/users" element={
        <ProtectedRoute path="/users"><Layout><UserManagement /></Layout></ProtectedRoute>
      } />
      <Route path="/audit" element={
        <ProtectedRoute path="/audit"><Layout><Audit /></Layout></ProtectedRoute>
      } />
      <Route path="/storefront-import" element={
        <ProtectedRoute path="/storefront-import"><Layout><StorefrontImport /></Layout></ProtectedRoute>
      } />
      <Route path="/stream-sessions" element={
        <ProtectedRoute path="/stream-sessions"><Layout><StreamSessions /></Layout></ProtectedRoute>
      } />
      <Route path="/audit-history" element={
        <ProtectedRoute path="/audit-history"><Layout><AuditHistory /></Layout></ProtectedRoute>
      } />
      <Route path="/singles" element={
        <ProtectedRoute path="/singles"><Layout><SinglesInventory /></Layout></ProtectedRoute>
      } />
      <Route path="/singles/add" element={
        <ProtectedRoute path="/singles/add"><Layout><AddSingle /></Layout></ProtectedRoute>
      } />
      <Route path="/singles/scan" element={
        <ProtectedRoute path="/singles/scan"><Layout><SinglesScan /></Layout></ProtectedRoute>
      } />
      <Route path="/singles/bulk-add" element={
        <ProtectedRoute path="/singles/bulk-add"><Layout><BulkAddSingles /></Layout></ProtectedRoute>
      } />
      <Route path="/singles/log" element={
        <ProtectedRoute path="/singles/log"><Layout><SinglesLog /></Layout></ProtectedRoute>
      } />
      <Route path="/slabs" element={
        <ProtectedRoute path="/slabs"><Layout><SlabsInventory /></Layout></ProtectedRoute>
      } />
      <Route path="/cards" element={
        <ProtectedRoute path="/singles"><Layout><Inventory /></Layout></ProtectedRoute>
      } />
      <Route path="/cards/scan" element={
        <ProtectedRoute path="/singles"><Layout><CardsScan /></Layout></ProtectedRoute>
      } />
      <Route path="/cards/log" element={
        <ProtectedRoute path="/singles"><Layout><CardsLog /></Layout></ProtectedRoute>
      } />
      <Route path="/cards/audit" element={
        <ProtectedRoute path="/cards/audit"><Layout><CardsAudit /></Layout></ProtectedRoute>
      } />
      <Route path="/cards/singles-view" element={
        <ProtectedRoute path="/cards/singles-view"><Layout><SinglesView /></Layout></ProtectedRoute>
      } />
      <Route path="/cards/stock-check" element={
        <ProtectedRoute path="/cards/stock-check"><Layout><StockCheck /></Layout></ProtectedRoute>
      } />
      <Route path="/cards/grading" element={
        <ProtectedRoute path="/cards/grading"><Layout><Grading /></Layout></ProtectedRoute>
      } />
      <Route path="/cards/show-return" element={
        <ProtectedRoute path="/cards/show-return"><Layout><ShowReconcile /></Layout></ProtectedRoute>
      } />
      {/* Japan inventory system — see scripts/add_japan_inventory_system.sql */}
      <Route path="/jp/inventory" element={
        <ProtectedRoute path="/jp/inventory"><Layout><JapanInventory /></Layout></ProtectedRoute>
      } />
      <Route path="/jp/acquisitions" element={
        <ProtectedRoute path="/jp/acquisitions"><Layout><JapanAcquisitions /></Layout></ProtectedRoute>
      } />
      <Route path="/jp/stream-sales" element={
        <ProtectedRoute path="/jp/stream-sales"><Layout><JapanStreamSales /></Layout></ProtectedRoute>
      } />
      <Route path="/jp/local-sales" element={
        <ProtectedRoute path="/jp/local-sales"><Layout><JapanLocalSales /></Layout></ProtectedRoute>
      } />
      <Route path="/jp/shipments" element={
        <ProtectedRoute path="/jp/shipments"><Layout><JapanShipments /></Layout></ProtectedRoute>
      } />
      <Route path="/jp/log" element={
        <ProtectedRoute path="/jp/log"><Layout><JapanLog /></Layout></ProtectedRoute>
      } />
      <Route path="/jp/add-product" element={
        <ProtectedRoute path="/jp/add-product"><Layout><JapanAddProduct /></Layout></ProtectedRoute>
      } />
      {/* China + FX finance — flag-gated (VITE_ENABLE_CN_JP_FINANCE). See sql/cn_jp_finance.sql */}
      {FEATURE_FLAGS.cnJpFinance && (
        <>
          <Route path="/cn/acquisitions" element={
            <ProtectedRoute path="/cn/acquisitions"><Layout><ChinaAcquisitions /></Layout></ProtectedRoute>
          } />
          <Route path="/cn/fx-transfers" element={
            <ProtectedRoute path="/cn/fx-transfers"><Layout><FxTransfers /></Layout></ProtectedRoute>
          } />
        </>
      )}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('[AppErrorBoundary]', error, info)
  }

  handleReload = (clearSession) => {
    if (clearSession) {
      try {
        localStorage.removeItem('luckyvault_user')
        localStorage.removeItem('luckyvault_session')
      } catch {}
    }
    window.location.replace(window.location.pathname + '?_r=' + Date.now())
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-vault-darker text-white flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-vault-card border border-vault-border rounded-xl p-6 text-center space-y-4">
            <h1 className="text-lg font-bold">Display Error — Reload Required</h1>
            <p className="text-sm text-gray-300">
              Something went wrong rendering this screen. Tap Reload to recover (no data was lost).
            </p>
            <p className="text-xs text-gray-400 break-words font-mono">
              {String(this.state.error?.message || this.state.error)}
            </p>
            <div className="flex flex-col gap-2 pt-2">
              <button
                type="button"
                onClick={() => this.handleReload(false)}
                className="btn btn-primary w-full"
              >
                Reload App
              </button>
              <button
                type="button"
                onClick={() => this.handleReload(true)}
                className="btn btn-secondary w-full"
              >
                Reset Login &amp; Reload
              </button>
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

function App() {
  return (
    <AppErrorBoundary>
      <BrowserRouter>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </BrowserRouter>
    </AppErrorBoundary>
  )
}

export default App
