import React from 'react';
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import { startUpdateChecks } from './utils/appUpdate'

// Create a query client with default options
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 2 * 60 * 1000, // 2 minutes - data is fresh for 2 min (reduced for better freshness)
      gcTime: 30 * 60 * 1000, // 30 minutes - keep in cache for 30 min (renamed from cacheTime in v5)
      refetchOnWindowFocus: true, // Smart refetch when window regains focus (only if data is stale)
      refetchOnMount: true, // Refetch on mount if data is stale (but use cache if fresh)
      refetchOnReconnect: true, // Refetch when network reconnects
      retry: 1, // Only retry once on failure
      // Note: refetchInterval is set per-query in hooks for different polling rates
    },
  },
})

console.log('🧪 React version:', React.version)
console.log('🧪 Environment:', process.env.NODE_ENV)
console.log('🧪 User Agent:', navigator.userAgent)
console.log('🧪 Current URL:', window.location.href)
console.log('🧪 Service Worker support:', 'serviceWorker' in navigator)

// Add platform class for Android-specific styling
if (typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent || '')) {
  document.documentElement.classList.add('platform-android')
}

// Add platform class for desktop styling
if (typeof navigator !== 'undefined') {
  const ua = navigator.userAgent || ''
  const isMobile = /android|iphone|ipad|ipod/i.test(ua)
  if (!isMobile) {
    document.documentElement.classList.add('platform-desktop')
  }
}

// iOS Home Screen app: iOS 26.1+ paints a blurred scrim over the top of
// black-translucent web apps. index.css pushes header text below it.
if (typeof navigator !== 'undefined' && navigator.standalone === true) {
  document.documentElement.classList.add('ios-standalone')
}

// Add global error handler to catch unhandled errors
window.addEventListener('error', (event) => {
  console.error('❌ Global error:', event.error, event.message, event.filename, event.lineno)
})

window.addEventListener('unhandledrejection', (event) => {
  console.error('❌ Unhandled promise rejection:', event.reason)
})

// Ensure root element exists before rendering
// This prevents white screen if service worker serves cached HTML before DOM is ready
const rootElement = document.getElementById('root');
if (!rootElement) {
  console.error('❌ Root element not found! Creating it...');
  // Create root element if it doesn't exist (shouldn't happen, but safety check)
  const newRoot = document.createElement('div');
  newRoot.id = 'root';
  document.body.appendChild(newRoot);
  try {
    createRoot(newRoot).render(
      <StrictMode>
        <ErrorBoundary>
          <QueryClientProvider client={queryClient}>
            <App />
          </QueryClientProvider>
        </ErrorBoundary>
      </StrictMode>
    );
    console.log('✅ App rendered successfully (created root element)');
  } catch (error) {
    console.error('❌ Failed to render app:', error);
  }
} else {
  try {
    createRoot(rootElement).render(
      <StrictMode>
        <ErrorBoundary>
          <QueryClientProvider client={queryClient}>
            <App />
          </QueryClientProvider>
        </ErrorBoundary>
      </StrictMode>
    );
    console.log('✅ App rendered successfully');
  } catch (error) {
    console.error('❌ Failed to render app:', error);
    // Show error message to user
    rootElement.innerHTML = `
      <div style="padding: 20px; text-align: center;">
        <h1 style="color: red;">Failed to load app</h1>
        <p>Please refresh the page or <a href="/login">go to login</a></p>
      </div>
    `;
  }
}

// Service worker (push notifications, offline copy) and automatic updates
window.addEventListener('load', startUpdateChecks)
