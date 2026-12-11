import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import './index.css'
import App from './App.tsx'
import { MultiCloudOverviewPage } from './pages/MultiCloudOverviewPage.tsx'
import { LoginPage } from './pages/LoginPage.tsx'
import { NewRequestPage } from './pages/NewRequestPage.tsx'
import { LinkedAccountsPage } from './pages/LinkedAccountsPage.tsx'
import { LinkedAccountDetailPage } from './pages/LinkedAccountDetailPage.tsx'
import { AzureSubscriptionsPage } from './pages/AzureSubscriptionsPage.tsx'
import { AzureSubscriptionDetailPage } from './pages/AzureSubscriptionDetailPage.tsx'
import { ResourceInventoryPage } from './pages/ResourceInventoryPage.tsx'
import { GcpDashboardPage } from './pages/GcpDashboardPage.tsx'
import { AuthProvider } from './lib/auth.tsx'
import { ProtectedRoute } from './components/ProtectedRoute.tsx'
import { AiChatWidget } from './components/AiChatWidget.tsx'

// Global Uncaught Error Loggers for Easy Copy-Pasting
if (typeof window !== "undefined") {
  window.addEventListener("error", (event) => {
    console.error("🔴 [GLOBAL UNCAUGHT ERROR]:", event.message, event.error || event);
  });

  window.addEventListener("unhandledrejection", (event) => {
    console.error("🔴 [GLOBAL UNHANDLED PROMISE REJECTION]:", event.reason || event);
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          {/* Public Login Route with Dual Panels */}
          <Route path="/login" element={<LoginPage />} />

          {/* Admin Multi-Cloud Landing Overview (AWS + Azure Combined) */}
          <Route
            path="/"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <MultiCloudOverviewPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/overview"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <MultiCloudOverviewPage />
              </ProtectedRoute>
            }
          />

          {/* Admin Full AWS & Azure Analytics Dashboards */}
          <Route
            path="/aws"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <App />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <App />
              </ProtectedRoute>
            }
          />
          <Route
            path="/azure"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <App />
              </ProtectedRoute>
            }
          />

          {/* Admin GCP Intelligence Dashboard & Projects */}
          <Route
            path="/gcp"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <GcpDashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/gcp/projects"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <GcpDashboardPage />
              </ProtectedRoute>
            }
          />

          {/* AWS Linked Accounts Directory */}
          <Route
            path="/linked-accounts"
            element={
              <ProtectedRoute allowedRoles={['admin', 'owner']}>
                <LinkedAccountsPage />
              </ProtectedRoute>
            }
          />

          {/* Dedicated AWS Linked Account Deep Dive */}
          <Route
            path="/linked-accounts/:linkedAccountId/*"
            element={
              <ProtectedRoute allowedRoles={['admin', 'owner']}>
                <LinkedAccountDetailPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/linked-accounts/:linkedAccountId"
            element={
              <ProtectedRoute allowedRoles={['admin', 'owner']}>
                <LinkedAccountDetailPage />
              </ProtectedRoute>
            }
          />

          {/* Azure Subscriptions Directory */}
          <Route
            path="/azure/subscriptions"
            element={
              <ProtectedRoute allowedRoles={['admin', 'owner']}>
                <AzureSubscriptionsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/azure/linked-accounts"
            element={
              <ProtectedRoute allowedRoles={['admin', 'owner']}>
                <AzureSubscriptionsPage />
              </ProtectedRoute>
            }
          />

          {/* Asset & Resource Inventory Directory */}
          <Route
            path="/inventory"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <ResourceInventoryPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/resources"
            element={
              <ProtectedRoute allowedRoles={['admin']}>
                <ResourceInventoryPage />
              </ProtectedRoute>
            }
          />

          {/* Dedicated Azure Subscription Deep Dive */}
          <Route
            path="/azure/subscriptions/:subscriptionId/*"
            element={
              <ProtectedRoute allowedRoles={['admin', 'owner']}>
                <AzureSubscriptionDetailPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/azure/subscriptions/:subscriptionId"
            element={
              <ProtectedRoute allowedRoles={['admin', 'owner']}>
                <AzureSubscriptionDetailPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/azure/linked-accounts/:subscriptionId/*"
            element={
              <ProtectedRoute allowedRoles={['admin', 'owner']}>
                <AzureSubscriptionDetailPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/azure/linked-accounts/:subscriptionId"
            element={
              <ProtectedRoute allowedRoles={['admin', 'owner']}>
                <AzureSubscriptionDetailPage />
              </ProtectedRoute>
            }
          />

          {/* Account Request Portal (Available to Admin, Owner & Basic users) */}
          <Route
            path="/newrequest"
            element={
              <ProtectedRoute allowedRoles={['admin', 'owner', 'basic']}>
                <NewRequestPage />
              </ProtectedRoute>
            }
          />

          {/* Fallback Catch-all: redirect to dashboard root, never forcefully to login */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>

        {/* Global Floating FinOps & Form AI Assistant */}
        <AiChatWidget />
      </BrowserRouter>
    </AuthProvider>
  </StrictMode>,
)
