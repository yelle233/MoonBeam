import React from 'react'
import ReactDOM from 'react-dom/client'
import 'katex/dist/katex.min.css'
import '../renderer/src/styles/tokens.css'
import '../renderer/src/styles/paper.css'
import '../renderer/src/styles/pdf.css'
import './styles/mobile.css'
import { installMobileApi } from './nativeBridge'
import { MobileApp } from './MobileApp'

installMobileApi()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MobileApp />
  </React.StrictMode>
)
