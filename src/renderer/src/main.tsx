import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import './styles/tokens.css'
import './styles/global.css'
import './styles/reader-dock.css'
import './styles/paper.css'
import './styles/pdf.css'
import './styles/comic.css'
import { App } from './App'

const rootEl = document.getElementById('root')!
createRoot(rootEl).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)

// Keep unused imports check clean if needed
void useEffect
void useState
