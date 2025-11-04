// app.js - WhatsApp Gateway dengan Baileys + Login System + API Token

const express = require('express');
const fs = require('fs');
const path = require('path');
const session = require('express-session');
const crypto = require('crypto');
const { default: makeWASocket, DisconnectReason, fetchLatestBaileysVersion, useMultiFileAuthState } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const QRCode = require('qrcode');

const app = express();

// Body parsing middleware - PENTING: urutan middleware matters!
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(express.static('public'));

// Debug middleware untuk cek semua request
app.use((req, res, next) => {
  if (req.method === 'POST') {
    console.log(`📝 ${req.method} ${req.url}`, {
      contentType: req.headers['content-type'],
      bodyKeys: Object.keys(req.body || {}),
      bodySize: JSON.stringify(req.body || {}).length
    });
  }
  next();
});

// Session configuration with better settings
app.use(session({
  secret: 'e752d2b798be5b69045319a7572d91214e4879ac67f1c96cd163645f94838b36',
  name: 'whatsapp.session',
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: { 
    secure: false,
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000
  }
}));

const PORT = process.env.PORT || 3000;

// Konfigurasi login
const LOGIN_CONFIG = {
  username: 'admin',
  password: 'password123'
};

// API Tokens storage (dalam production gunakan database)
let apiTokens = new Map();

let sock;
let qrCodeBase64 = null;

// Generate API Token
function generateApiToken() {
  return crypto.randomBytes(32).toString('hex');
}

// Middleware untuk mengecek login (khusus untuk web interface)
function requireLogin(req, res, next) {
  console.log(`🔍 Checking session for ${req.url}:`, {
    isLoggedIn: req.session.isLoggedIn,
    sessionID: req.sessionID?.substring(0, 8) + '...'
  });
  
  if (req.session.isLoggedIn) {
    next();
  } else {
    console.log(`❌ Unauthorized access to ${req.url}`);
    res.status(401).json({ success: false, error: 'Unauthorized - Please login first' });
  }
}

// Middleware untuk mengecek API Token (khusus untuk API endpoints)
function requireApiToken(req, res, next) {
  const token = req.headers['authorization']?.replace('Bearer ', '') || req.query.token;
  
  if (!token) {
    return res.status(401).json({ 
      success: false, 
      error: 'API token required. Include in Authorization header or token query parameter.' 
    });
  }
  
  const tokenData = apiTokens.get(token);
  if (!tokenData) {
    return res.status(401).json({ 
      success: false, 
      error: 'Invalid API token' 
    });
  }
  
  // Update last used
  tokenData.lastUsed = new Date();
  apiTokens.set(token, tokenData);
  
  req.apiToken = tokenData;
  next();
}

function isSockReady() {
  return sock && sock.user && sock.sendMessage;
}

async function startSock() {
  try {
    const { state, saveCreds } = await useMultiFileAuthState('auth');
    const { version } = await fetchLatestBaileysVersion();
    sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        qrCodeBase64 = await QRCode.toDataURL(qr);
        console.log('📱 QR Code generated');
      }

      if (connection === 'close') {
        const shouldReconnect = (lastDisconnect.error = new Boom(lastDisconnect?.error))?.output?.statusCode !== DisconnectReason.loggedOut;
        console.log('🔌 Connection closed, reconnecting:', shouldReconnect);
        if (shouldReconnect) {
          setTimeout(startSock, 3000);
        }
      } else if (connection === 'open') {
        console.log('✅ WhatsApp connection opened');
        qrCodeBase64 = null;
      }
    });
  } catch (error) {
    console.error('❌ Error starting WhatsApp socket:', error);
    setTimeout(startSock, 5000);
  }
}

startSock();

// Route: Serve main page (gabungan login + dashboard)
app.get('/', (req, res) => {
  console.log('🏠 Serving main page');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Route: Login endpoint (for backward compatibility)
app.get('/login', (req, res) => {
  console.log('📝 Login route accessed - redirecting to main page');
  res.redirect('/');
});

// Route: Handle login POST
app.post('/login', (req, res) => {
  console.log('📥 Raw request body:', req.body);
  console.log('📥 Request headers:', req.headers['content-type']);
  
  const { username, password } = req.body;
  
  console.log('🔐 Login attempt:', { 
    username: username || 'MISSING', 
    password: password ? `${password.length} chars` : 'MISSING',
    bodyKeys: Object.keys(req.body)
  });
  
  if (!username || !password) {
    console.log('❌ Missing username or password');
    return res.status(400).json({ 
      success: false, 
      error: 'Username dan password harus diisi' 
    });
  }
  
  if (username === LOGIN_CONFIG.username && password === LOGIN_CONFIG.password) {
    req.session.isLoggedIn = true;
    req.session.username = username;
    console.log('✅ Login successful for:', username);
    res.json({ success: true, message: 'Login successful' });
  } else {
    console.log('❌ Invalid credentials - Expected:', LOGIN_CONFIG.username, 'Got:', username);
    res.status(401).json({ success: false, error: 'Username atau password salah' });
  }
});

// Route: Logout session (keluar dari sistem)
app.get('/auth-logout', (req, res) => {
  console.log('🚪 User logging out from system');
  req.session.destroy((err) => {
    if (err) {
      console.error('Error destroying session:', err);
    }
    res.redirect('/');
  });
});

// ================================
// API TOKEN MANAGEMENT ENDPOINTS
// ================================

// Generate new API token (requires web login)
app.post('/api/tokens', requireLogin, (req, res) => {
  const { name, description } = req.body;
  
  if (!name) {
    return res.status(400).json({
      success: false,
      error: 'Token name is required'
    });
  }
  
  const token = generateApiToken();
  const tokenData = {
    token,
    name,
    description: description || '',
    createdAt: new Date(),
    lastUsed: null,
    createdBy: req.session.username
  };
  
  apiTokens.set(token, tokenData);
  
  console.log(`🔑 New API token created: ${name} by ${req.session.username}`);
  
  res.json({
    success: true,
    data: {
      token,
      name,
      description,
      createdAt: tokenData.createdAt
    }
  });
});

// List all tokens (requires web login)
app.get('/api/tokens', requireLogin, (req, res) => {
  const tokens = Array.from(apiTokens.values()).map(tokenData => ({
    name: tokenData.name,
    description: tokenData.description,
    createdAt: tokenData.createdAt,
    lastUsed: tokenData.lastUsed,
    createdBy: tokenData.createdBy,
    token: tokenData.token.substring(0, 8) + '...' // Show only first 8 chars for security
  }));
  
  res.json({
    success: true,
    data: tokens
  });
});

// Delete token (requires web login)
app.delete('/api/tokens/:token', requireLogin, (req, res) => {
  const tokenStart = req.params.token;
  
  // Find token that starts with the provided string
  let fullToken = null;
  for (const [token, tokenData] of apiTokens.entries()) {
    if (token.startsWith(tokenStart)) {
      fullToken = token;
      break;
    }
  }
  
  if (fullToken && apiTokens.has(fullToken)) {
    const tokenData = apiTokens.get(fullToken);
    apiTokens.delete(fullToken);
    console.log(`🗑️ API token deleted: ${tokenData.name}`);
    
    res.json({
      success: true,
      message: 'Token deleted successfully'
    });
  } else {
    res.status(404).json({
      success: false,
      error: 'Token not found'
    });
  }
});

// ================================
// WEB INTERFACE ENDPOINTS
// ================================

// Endpoint: QR code base64 (dengan login check)
app.get('/qr', requireLogin, (req, res) => {
  console.log('📱 QR request - Status:', qrCodeBase64 ? 'QR Available' : 'No QR/Connected');
  
  if (!qrCodeBase64) {
    return res.json({ 
      status: 'connected or no QR available',
      connected: isSockReady()
    });
  }
  res.json({ status: 'pending', qr: qrCodeBase64 });
});

// Endpoint: WhatsApp Logout
app.get('/logout', requireLogin, async (req, res) => {
  console.log('🔴 WhatsApp logout requested');
  try {
    if (sock && sock.logout) {
      await sock.logout();
      console.log('✅ WhatsApp logout successful');
    }
    qrCodeBase64 = null;
    res.json({ success: true, message: 'Logged out successfully' });
  } catch (e) {
    console.error('❌ WhatsApp logout error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

// Endpoint: Force clear WhatsApp session
app.get('/force-clear-wa', requireLogin, async (req, res) => {
  console.log('🗑️ Force clear WhatsApp session requested');
  try {
    if (sock && sock.logout) {
      try {
        await sock.logout();
        console.log('✅ WhatsApp logged out before clearing');
      } catch (e) {
        console.log('⚠️ Logout error (normal):', e.message);
      }
    }
    
    const authPath = path.join(__dirname, 'auth');
    if (fs.existsSync(authPath)) {
      fs.rmSync(authPath, { recursive: true, force: true });
      console.log('🗑️ Auth folder deleted');
    }
    
    sock = null;
    qrCodeBase64 = null;
    
    console.log('🔄 Restarting WhatsApp connection...');
    setTimeout(() => {
      startSock();
    }, 2000);
    
    res.json({ 
      success: true, 
      message: 'WhatsApp session cleared. QR code akan muncul dalam beberapa detik.' 
    });
    
  } catch (error) {
    console.error('❌ Force clear error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// ================================
// PUBLIC API ENDPOINTS (Require API Token)
// ================================

// API: Send message via POST
app.post('/api/send-message', requireApiToken, async (req, res) => {
  const { to, message } = req.body;
  
  console.log('📤 API Send message request:', { 
    to: to?.substring(0, 4) + '***', 
    messageLength: message?.length,
    apiToken: req.apiToken.name
  });
  
  if (!to || !message) {
    return res.status(400).json({ 
      success: false, 
      error: 'Both "to" and "message" fields are required' 
    });
  }
  
  if (!isSockReady()) {
    return res.status(503).json({ 
      success: false, 
      error: 'WhatsApp is not connected. Please scan QR code first.' 
    });
  }

  try {
    await sock.sendMessage(to + '@s.whatsapp.net', { text: message });
    console.log('✅ API Message sent successfully to:', to);
    
    res.json({ 
      success: true,
      data: {
        to,
        message,
        timestamp: new Date().toISOString()
      }
    });
  } catch (err) {
    console.error('❌ API Send message error:', err);
    res.status(500).json({ 
      success: false, 
      error: err.message 
    });
  }
});

// API: Send message via GET (for quick testing)
app.get('/api/send-message', requireApiToken, async (req, res) => {
  const { to, message } = req.query;
  
  console.log('📤 API Send message via URL:', { 
    to: to?.substring(0, 4) + '***', 
    messageLength: message?.length,
    apiToken: req.apiToken.name
  });
  
  if (!to || !message) {
    return res.status(400).json({ 
      success: false, 
      error: 'Both "to" and "message" query parameters are required' 
    });
  }
  
  if (!isSockReady()) {
    return res.status(503).json({ 
      success: false, 
      error: 'WhatsApp is not connected. Please scan QR code first.' 
    });
  }

  try {
    await sock.sendMessage(to + '@s.whatsapp.net', { text: message });
    console.log('✅ API Message sent via URL to:', to);
    
    res.json({ 
      success: true,
      data: {
        to,
        message,
        timestamp: new Date().toISOString()
      }
    });
  } catch (err) {
    console.error('❌ API Send message via URL error:', err);
    res.status(500).json({ 
      success: false, 
      error: err.message 
    });
  }
});

// API: Get connection status
app.get('/api/status', requireApiToken, (req, res) => {
  const isConnected = isSockReady();
  
  res.json({
    success: true,
    data: {
      connected: isConnected,
      hasQR: !!qrCodeBase64,
      status: isConnected ? 'connected' : (qrCodeBase64 ? 'waiting_for_qr_scan' : 'disconnected'),
      timestamp: new Date().toISOString()
    }
  });
});

// API Documentation endpoint
app.get('/api/docs', (req, res) => {
  const host = `${req.protocol}://${req.get('host')}`;
  
  res.send(`
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>WhatsApp Gateway API Documentation</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <link href="https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/themes/prism-tomorrow.min.css" rel="stylesheet">
    <script src="https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/components/prism-core.min.js"></script>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/plugins/autoloader/prism-autoloader.min.js"></script>
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&display=swap');
        
        :root {
            --primary-gradient: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            --success-gradient: linear-gradient(135deg, #10b981 0%, #059669 100%);
            --danger-gradient: linear-gradient(135deg, #ef4444 0%, #dc2626 100%);
            --warning-gradient: linear-gradient(135deg, #f59e0b 0%, #d97706 100%);
            --glass-bg: rgba(255, 255, 255, 0.25);
            --glass-border: rgba(255, 255, 255, 0.18);
        }
        
        * {
            scroll-behavior: smooth;
        }
        
        body { 
            font-family: 'Inter', sans-serif; 
            background: linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%);
        }
        
        .gradient-bg {
            background: var(--primary-gradient);
            position: relative;
            overflow: hidden;
        }
        
        .gradient-bg::before {
            content: '';
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            background: url("data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%23ffffff' fill-opacity='0.1'%3E%3Ccircle cx='30' cy='30' r='2'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E");
            animation: float 20s infinite linear;
        }
        
        @keyframes float {
            0% { transform: translateX(0px) translateY(0px); }
            100% { transform: translateX(-60px) translateY(-60px); }
        }
        
        @keyframes slideInUp {
            from {
                opacity: 0;
                transform: translateY(30px);
            }
            to {
                opacity: 1;
                transform: translateY(0);
            }
        }
        
        @keyframes fadeIn {
            from { opacity: 0; }
            to { opacity: 1; }
        }
        
        @keyframes pulse {
            0%, 100% { transform: scale(1); }
            50% { transform: scale(1.05); }
        }
        
        .animate-slide-up {
            animation: slideInUp 0.6s ease-out;
        }
        
        .animate-fade-in {
            animation: fadeIn 0.8s ease-out;
        }
        
        .glass-card {
            background: var(--glass-bg);
            backdrop-filter: blur(16px);
            border: 1px solid var(--glass-border);
            box-shadow: 0 8px 32px rgba(31, 38, 135, 0.37);
        }
        
        .code-block {
            background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%);
            border-radius: 12px;
            padding: 20px;
            color: #e2e8f0;
            font-family: 'JetBrains Mono', 'Monaco', 'Menlo', monospace;
            font-size: 14px;
            line-height: 1.6;
            overflow-x: auto;
            position: relative;
            border: 1px solid #334155;
            box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
        }
        
        .code-block::before {
            content: '';
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            height: 1px;
            background: linear-gradient(90deg, transparent, #64748b, transparent);
        }
        
        .api-badge {
            display: inline-flex;
            align-items: center;
            padding: 6px 12px;
            border-radius: 8px;
            font-size: 12px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.5px;
            box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
            transition: all 0.2s ease;
        }
        
        .api-badge:hover {
            transform: translateY(-1px);
            box-shadow: 0 4px 8px rgba(0, 0, 0, 0.15);
        }
        
        .method-post { 
            background: var(--success-gradient);
            color: white;
        }
        
        .method-get { 
            background: linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%);
            color: white;
        }
        
        .method-delete { 
            background: var(--danger-gradient);
            color: white;
        }
        
        .copy-btn {
            position: absolute;
            top: 12px;
            right: 12px;
            background: rgba(30, 41, 59, 0.8);
            backdrop-filter: blur(4px);
            border: 1px solid #475569;
            color: #cbd5e1;
            padding: 6px 12px;
            border-radius: 6px;
            font-size: 11px;
            font-weight: 500;
            cursor: pointer;
            transition: all 0.2s ease;
            text-transform: uppercase;
            letter-spacing: 0.5px;
        }
        
        .copy-btn:hover {
            background: rgba(51, 65, 85, 0.9);
            color: #f1f5f9;
            transform: translateY(-1px);
        }
        
        .copy-btn.copied {
            background: var(--success-gradient);
            color: white;
            animation: pulse 0.3s ease;
        }
        
        .toc-link {
            transition: all 0.3s ease;
            padding: 8px 12px;
            border-radius: 8px;
            border-left: 3px solid transparent;
            position: relative;
        }
        
        .toc-link:hover {
            background: linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%);
            border-left-color: #667eea;
            transform: translateX(4px);
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
        }
        
        .card-hover {
            transition: all 0.3s ease;
        }
        
        .card-hover:hover {
            transform: translateY(-2px);
            box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04);
        }
        
        .gradient-text {
            background: var(--primary-gradient);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
        }
        
        .hero-badge {
            background: var(--glass-bg);
            backdrop-filter: blur(16px);
            border: 1px solid var(--glass-border);
        }
        
        .status-indicator {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: #10b981;
            box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.3);
            animation: pulse 2s infinite;
        }
        
        .feature-icon {
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            background-clip: text;
            font-size: 1.5rem;
        }
        
        .section-card {
            background: white;
            border-radius: 16px;
            box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
            border: 1px solid #e2e8f0;
            transition: all 0.3s ease;
        }
        
        .section-card:hover {
            box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04);
        }
        
        .highlight-box {
            background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%);
            border: 1px solid #93c5fd;
            border-radius: 12px;
            position: relative;
            overflow: hidden;
        }
        
        .highlight-box::before {
            content: '';
            position: absolute;
            top: 0;
            left: 0;
            width: 4px;
            height: 100%;
            background: var(--primary-gradient);
        }
        
        .warning-box {
            background: linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%);
            border: 1px solid #fbbf24;
            border-radius: 12px;
            position: relative;
            overflow: hidden;
        }
        
        .warning-box::before {
            content: '';
            position: absolute;
            top: 0;
            left: 0;
            width: 4px;
            height: 100%;
            background: var(--warning-gradient);
        }
        
        .error-box {
            background: linear-gradient(135deg, #fef2f2 0%, #fecaca 100%);
            border: 1px solid #f87171;
            border-radius: 12px;
            position: relative;
            overflow: hidden;
        }
        
        .error-box::before {
            content: '';
            position: absolute;
            top: 0;
            left: 0;
            width: 4px;
            height: 100%;
            background: var(--danger-gradient);
        }
        
        .phone-example {
            background: white;
            border: 2px solid #e2e8f0;
            border-radius: 12px;
            transition: all 0.3s ease;
            position: relative;
            overflow: hidden;
        }
        
        .phone-example:hover {
            border-color: #667eea;
            transform: translateY(-2px);
            box-shadow: 0 8px 25px rgba(102, 126, 234, 0.15);
        }
        
        .floating-element {
            animation: float 6s ease-in-out infinite;
        }
        
        @keyframes float {
            0%, 100% { transform: translateY(0px); }
            50% { transform: translateY(-10px); }
        }
        
        .tech-badge {
            background: linear-gradient(135deg, #1f2937 0%, #111827 100%);
            color: white;
            border: 1px solid #374151;
        }
        
        .tech-badge:hover {
            background: linear-gradient(135deg, #374151 0%, #1f2937 100%);
            transform: translateY(-1px);
        }
    </style>
</head>
<body class="bg-gradient-to-br from-slate-50 to-slate-100">
    <!-- Header -->
    <div class="gradient-bg relative">
        <div class="max-w-7xl mx-auto px-6 py-16 relative z-10">
            <div class="text-center text-white animate-slide-up">
                <div class="mb-6">
                    <div class="inline-flex items-center justify-center w-20 h-20 bg-white/20 backdrop-blur-sm rounded-full mb-4 floating-element">
                        <span class="text-3xl">📱</span>
                    </div>
                </div>
                <h1 class="text-5xl md:text-6xl font-bold mb-6 leading-tight">
                    WhatsApp Gateway
                    <span >API Documentation</span>
                </h1>
                <p class="text-xl md:text-2xl opacity-90 mb-8 max-w-3xl mx-auto leading-relaxed">
                    Send WhatsApp messages programmatically with our powerful, easy-to-use REST API
                </p>
                <div class="flex flex-wrap items-center justify-center gap-4 text-sm mb-8">
                    <span class="hero-badge px-4 py-2 rounded-full flex items-center gap-2">
                        <div class="status-indicator"></div>
                        Version 1.0.0
                    </span>
                    <span class="hero-badge px-4 py-2 rounded-full">⚡ REST API</span>
                    <span class="hero-badge px-4 py-2 rounded-full">🔐 Bearer Token Auth</span>
                    <span class="hero-badge px-4 py-2 rounded-full">🚀 Real-time</span>
                </div>
                <div class="flex flex-col sm:flex-row gap-4 justify-center">
                    <a href="#getting-started" class="inline-flex items-center px-8 py-4 bg-white text-slate-900 rounded-full font-semibold hover:bg-slate-100 transition-all duration-300 hover:scale-105 hover:shadow-xl">
                        <span class="mr-2">🚀</span>
                        Get Started
                    </a>
                    <a href="#examples" class="inline-flex items-center px-8 py-4 bg-white/20 backdrop-blur-sm text-white rounded-full font-semibold hover:bg-white/30 transition-all duration-300 border border-white/30">
                        <span class="mr-2">💡</span>
                        View Examples
                    </a>
                </div>
            </div>
        </div>
    </div>

    <div class="max-w-7xl mx-auto px-6 py-12">
        <div class="grid lg:grid-cols-4 gap-8">
            
            <!-- Table of Contents -->
            <div class="lg:col-span-1">
                <div class="sticky top-8 animate-fade-in">
                    <div class="section-card p-6">
                        <h3 class="font-bold text-slate-900 mb-6 text-lg flex items-center">
                            <span class="feature-icon mr-2">📚</span>
                            Table of Contents
                        </h3>
                        <nav class="space-y-1 text-sm">
                            <a href="#getting-started" class="block text-slate-600 hover:text-slate-900 toc-link">
                                <span class="feature-icon mr-2">🚀</span> Getting Started
                            </a>
                            <a href="#authentication" class="block text-slate-600 hover:text-slate-900 toc-link">
                                <span class="feature-icon mr-2">🔐</span> Authentication
                            </a>
                            <a href="#endpoints" class="block text-slate-600 hover:text-slate-900 toc-link">
                                <span class="feature-icon mr-2">📡</span> API Endpoints
                            </a>
                            <a href="#send-message-post" class="block text-slate-600 hover:text-slate-900 toc-link pl-6">
                                • Send Message (POST)
                            </a>
                            <a href="#send-message-get" class="block text-slate-600 hover:text-slate-900 toc-link pl-6">
                                • Send Message (GET)
                            </a>
                            <a href="#status-check" class="block text-slate-600 hover:text-slate-900 toc-link pl-6">
                                • Status Check
                            </a>
                            <a href="#response-format" class="block text-slate-600 hover:text-slate-900 toc-link">
                                <span class="feature-icon mr-2">📄</span> Response Format
                            </a>
                            <a href="#phone-format" class="block text-slate-600 hover:text-slate-900 toc-link">
                                <span class="feature-icon mr-2">📞</span> Phone Format
                            </a>
                            <a href="#examples" class="block text-slate-600 hover:text-slate-900 toc-link">
                                <span class="feature-icon mr-2">💡</span> Examples
                            </a>
                        </nav>
                    </div>
                </div>
            </div>

            <!-- Main Content -->
            <div class="lg:col-span-3 space-y-8">
                
                <!-- Getting Started -->
                <section id="getting-started" class="section-card p-8 card-hover animate-slide-up">
                    <div class="flex items-center mb-6">
                        <span class="text-3xl mr-3">🚀</span>
                        <h2 class="text-3xl font-bold text-slate-900">Getting Started</h2>
                    </div>
                    <div class="space-y-6">
                        <div class="highlight-box p-6">
                            <h4 class="font-bold text-blue-900 mb-4 flex items-center">
                                <span class="mr-2">⚡</span>
                                Quick Setup Steps:
                            </h4>
                            <div class="grid md:grid-cols-2 gap-4">
                                <div class="space-y-3">
                                    <div class="flex items-start space-x-3">
                                        <div class="w-6 h-6 bg-blue-500 text-white rounded-full flex items-center justify-center text-xs font-bold">1</div>
                                        <div>
                                            <span class="font-medium">Login to Dashboard</span>
                                            <p class="text-sm text-blue-700">Access the web interface</p>
                                        </div>
                                    </div>
                                    <div class="flex items-start space-x-3">
                                        <div class="w-6 h-6 bg-blue-500 text-white rounded-full flex items-center justify-center text-xs font-bold">2</div>
                                        <div>
                                            <span class="font-medium">Generate API Token</span>
                                            <p class="text-sm text-blue-700">Create your authentication token</p>
                                        </div>
                                    </div>
                                </div>
                                <div class="space-y-3">
                                    <div class="flex items-start space-x-3">
                                        <div class="w-6 h-6 bg-blue-500 text-white rounded-full flex items-center justify-center text-xs font-bold">3</div>
                                        <div>
                                            <span class="font-medium">Connect WhatsApp</span>
                                            <p class="text-sm text-blue-700">Scan QR code to link account</p>
                                        </div>
                                    </div>
                                    <div class="flex items-start space-x-3">
                                        <div class="w-6 h-6 bg-blue-500 text-white rounded-full flex items-center justify-center text-xs font-bold">4</div>
                                        <div>
                                            <span class="font-medium">Start Sending</span>
                                            <p class="text-sm text-blue-700">Use your token in API requests</p>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div class="warning-box p-6">
                            <h4 class="font-bold text-amber-900 mb-4 flex items-center">
                                <span class="mr-2">⚠️</span>
                                Important Security Notes:
                            </h4>
                            <ul class="space-y-2 text-amber-800">
                                <li class="flex items-start space-x-2">
                                    <span class="text-amber-500 mt-1">•</span>
                                    <span>Keep your API token secure and never share it publicly</span>
                                </li>
                                <li class="flex items-start space-x-2">
                                    <span class="text-amber-500 mt-1">•</span>
                                    <span>WhatsApp must be connected for messages to be sent</span>
                                </li>
                                <li class="flex items-start space-x-2">
                                    <span class="text-amber-500 mt-1">•</span>
                                    <span>Phone numbers must include country code without + sign</span>
                                </li>
                            </ul>
                        </div>
                    </div>
                </section>

                <!-- Authentication -->
                <section id="authentication" class="section-card p-8 card-hover animate-slide-up">
                    <div class="flex items-center mb-6">
                        <span class="text-3xl mr-3">🔐</span>
                        <h2 class="text-3xl font-bold text-slate-900">Authentication</h2>
                    </div>
                    <p class="text-slate-600 mb-6 text-lg">This API uses Bearer Token authentication. Include your token in requests using one of these methods:</p>
                    
                    <div class="grid md:grid-cols-2 gap-6">
                        <div class="highlight-box p-6">
                            <h4 class="font-bold mb-4 flex items-center text-blue-900">
                                <span class="mr-2">✅</span>
                                Authorization Header (Recommended)
                            </h4>
                            <div class="relative">
                                <div class="code-block">Authorization: Bearer your_api_token_here</div>
                                <button class="copy-btn" onclick="copyToClipboard('Authorization: Bearer your_api_token_here')">Copy</button>
                            </div>
                        </div>
                        <div class="bg-slate-50 p-6 rounded-lg border">
                            <h4 class="font-bold mb-4 flex items-center text-slate-700">
                                <span class="mr-2">🔗</span>
                                Query Parameter
                            </h4>
                            <div class="relative">
                                <div class="code-block">?token=your_api_token_here</div>
                                <button class="copy-btn" onclick="copyToClipboard('?token=your_api_token_here')">Copy</button>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- API Endpoints -->
                <section id="endpoints" class="section-card p-8 card-hover animate-slide-up">
                    <div class="flex items-center mb-8">
                        <span class="text-3xl mr-3">📡</span>
                        <h2 class="text-3xl font-bold text-slate-900">API Endpoints</h2>
                    </div>
                    
                    <!-- Send Message POST -->
                    <div id="send-message-post" class="mb-12 pb-8 border-b border-slate-200">
                        <div class="flex flex-wrap items-center gap-4 mb-6">
                            <span class="api-badge method-post">POST</span>
                            <h3 class="text-2xl font-bold text-slate-900">/api/send-message</h3>
                        </div>
                        <p class="text-slate-600 mb-6 text-lg">Send a WhatsApp message using JSON payload</p>
                        
                        <div class="grid lg:grid-cols-2 gap-6 mb-6">
                            <div class="bg-slate-50 p-6 rounded-lg">
                                <h4 class="font-bold mb-4 flex items-center">
                                    <span class="mr-2">📋</span>
                                    Headers
                                </h4>
                                <div class="relative">
                                    <div class="code-block">Content-Type: application/json
Authorization: Bearer your_token</div>
                                    <button class="copy-btn" onclick="copyToClipboard('Content-Type: application/json\\nAuthorization: Bearer your_token')">Copy</button>
                                </div>
                            </div>
                            <div class="bg-slate-50 p-6 rounded-lg">
                                <h4 class="font-bold mb-4 flex items-center">
                                    <span class="mr-2">📝</span>
                                    Request Body
                                </h4>
                                <div class="relative">
                                    <div class="code-block">{
  "to": "628123456789",
  "message": "Hello from API!"
}</div>
                                    <button class="copy-btn" onclick="copyToClipboard('{\\n  \"to\": \"628123456789\",\\n  \"message\": \"Hello from API!\"\\n}')">Copy</button>
                                </div>
                            </div>
                        </div>
                        
                        <h4 class="font-bold mb-4 flex items-center text-lg">
                            <span class="mr-2">🖥️</span>
                            cURL Example
                        </h4>
                        <div class="relative">
                            <div class="code-block">curl -X POST https://your-domain.com/api/send-message \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer your_api_token_here" \\
  -d '{"to": "628123456789", "message": "Hello from API!"}'</div>
                            <button class="copy-btn" onclick="copyToClipboard('curl -X POST https://your-domain.com/api/send-message \\\\\\n  -H \"Content-Type: application/json\" \\\\\\n  -H \"Authorization: Bearer your_api_token_here\" \\\\\\n  -d \\'{\"to\": \"628123456789\", \"message\": \"Hello from API!\"}\\\'')">Copy</button>
                        </div>
                    </div>

                    <!-- Send Message GET -->
                    <div id="send-message-get" class="mb-12 pb-8 border-b border-slate-200">
                        <div class="flex flex-wrap items-center gap-4 mb-6">
                            <span class="api-badge method-get">GET</span>
                            <h3 class="text-2xl font-bold text-slate-900">/api/send-message</h3>
                        </div>
                        <p class="text-slate-600 mb-6 text-lg">Send a WhatsApp message using URL parameters (for quick testing)</p>
                        
                        <h4 class="font-bold mb-4 flex items-center text-lg">
                            <span class="mr-2">⚙️</span>
                            Parameters
                        </h4>
                        <div class="bg-slate-50 p-6 rounded-lg mb-6">
                            <div class="grid grid-cols-1 md:grid-cols-3 gap-6 text-sm">
                                <div class="bg-white p-4 rounded-lg border">
                                    <div class="font-bold text-slate-900 mb-1">to <span class="text-red-500">*</span></div>
                                    <div class="text-slate-600">Phone number with country code</div>
                                </div>
                                <div class="bg-white p-4 rounded-lg border">
                                    <div class="font-bold text-slate-900 mb-1">message <span class="text-red-500">*</span></div>
                                    <div class="text-slate-600">Message text to send</div>
                                </div>
                                <div class="bg-white p-4 rounded-lg border">
                                    <div class="font-bold text-slate-900 mb-1">token <span class="text-red-500">*</span></div>
                                    <div class="text-slate-600">Your API token</div>
                                </div>
                            </div>
                        </div>
                        
                        <h4 class="font-bold mb-4 flex items-center text-lg">
                            <span class="mr-2">🔗</span>
                            Example URL
                        </h4>
                        <div class="relative">
                            <div class="code-block">https://your-domain.com/api/send-message?to=628123456789&message=Hello%20from%20API&token=your_api_token_here</div>
                            <button class="copy-btn" onclick="copyToClipboard('https://your-domain.com/api/send-message?to=628123456789&message=Hello%20from%20API&token=your_api_token_here')">Copy</button>
                        </div>
                    </div>

                    <!-- Status Check -->
                    <div id="status-check" class="mb-8">
                        <div class="flex flex-wrap items-center gap-4 mb-6">
                            <span class="api-badge method-get">GET</span>
                            <h3 class="text-2xl font-bold text-slate-900">/api/status</h3>
                        </div>
                        <p class="text-slate-600 mb-6 text-lg">Check WhatsApp connection status</p>
                        
                        <h4 class="font-bold mb-4 flex items-center text-lg">
                            <span class="mr-2">🖥️</span>
                            cURL Example
                        </h4>
                        <div class="relative">
                            <div class="code-block">curl -H "Authorization: Bearer your_api_token_here" \\
     https://your-domain.com/api/status</div>
                            <button class="copy-btn" onclick="copyToClipboard('curl -H \"Authorization: Bearer your_api_token_here\" \\\\\\n     https://your-domain.com/api/status')">Copy</button>
                        </div>
                    </div>
                </section>

                <!-- Response Format -->
                <section id="response-format" class="section-card p-8 card-hover animate-slide-up">
                    <div class="flex items-center mb-6">
                        <span class="text-3xl mr-3">📄</span>
                        <h2 class="text-3xl font-bold text-slate-900">Response Format</h2>
                    </div>
                    <div class="grid md:grid-cols-2 gap-6">
                        <div class="highlight-box p-6">
                            <h4 class="font-bold mb-4 text-green-700 flex items-center text-lg">
                                <span class="mr-2">✅</span>
                                Success Response
                            </h4>
                            <div class="relative">
                                <div class="code-block">{
  "success": true,
  "data": {
    "to": "628123456789",
    "message": "Hello from API!",
    "timestamp": "2024-01-01T12:00:00.000Z"
  }
}</div>
                                <button class="copy-btn" onclick="copyToClipboard('{\\n  \"success\": true,\\n  \"data\": {\\n    \"to\": \"628123456789\",\\n    \"message\": \"Hello from API!\",\\n    \"timestamp\": \"2024-01-01T12:00:00.000Z\"\\n  }\\n}')">Copy</button>
                            </div>
                        </div>
                        <div class="error-box p-6">
                            <h4 class="font-bold mb-4 text-red-700 flex items-center text-lg">
                                <span class="mr-2">❌</span>
                                Error Response
                            </h4>
                            <div class="relative">
                                <div class="code-block">{
  "success": false,
  "error": "WhatsApp is not connected. Please scan QR code first."
}</div>
                                <button class="copy-btn" onclick="copyToClipboard('{\\n  \"success\": false,\\n  \"error\": \"WhatsApp is not connected. Please scan QR code first.\"\\n}')">Copy</button>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- Phone Number Format -->
                <section id="phone-format" class="section-card p-8 card-hover animate-slide-up">
                    <div class="flex items-center mb-6">
                        <span class="text-3xl mr-3">📞</span>
                        <h2 class="text-3xl font-bold text-slate-900">Phone Number Format</h2>
                    </div>
                    <p class="text-slate-600 mb-6 text-lg">Phone numbers must include the country code without the + sign:</p>
                    
                    <div class="grid md:grid-cols-3 gap-4 mb-8">
                        <div class="phone-example p-6 text-center">
                            <div class="text-4xl mb-4">🇮🇩</div>
                            <div class="font-bold text-slate-900 mb-2">Indonesia</div>
                            <div class="code-block text-center">628123456789</div>
                        </div>
                        <div class="phone-example p-6 text-center">
                            <div class="text-4xl mb-4">🇺🇸</div>
                            <div class="font-bold text-slate-900 mb-2">USA</div>
                            <div class="code-block text-center">11234567890</div>
                        </div>
                        <div class="phone-example p-6 text-center">
                            <div class="text-4xl mb-4">🇬🇧</div>
                            <div class="font-bold text-slate-900 mb-2">United Kingdom</div>
                            <div class="code-block text-center">447123456789</div>
                        </div>
                    </div>
                    
                    <div class="error-box p-6">
                        <h4 class="font-bold text-red-700 mb-4 flex items-center">
                            <span class="mr-2">❌</span>
                            Incorrect Format Examples
                        </h4>
                        <div class="grid md:grid-cols-3 gap-4 text-red-800 text-sm">
                            <div class="bg-white/50 p-3 rounded-lg">
                                <code class="text-red-600">+628123456789</code>
                                <div class="mt-1">Don't include +</div>
                            </div>
                            <div class="bg-white/50 p-3 rounded-lg">
                                <code class="text-red-600">08123456789</code>
                                <div class="mt-1">Missing country code</div>
                            </div>
                            <div class="bg-white/50 p-3 rounded-lg">
                                <code class="text-red-600">8123456789</code>
                                <div class="mt-1">Missing country code</div>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- Examples -->
                <section id="examples" class="section-card p-8 card-hover animate-slide-up">
                    <div class="flex items-center mb-6">
                        <span class="text-3xl mr-3">💡</span>
                        <h2 class="text-3xl font-bold text-slate-900">Example Implementations</h2>
                    </div>
                    
                    <div class="space-y-8">
                        <!-- JavaScript Example -->
                        <div class="bg-gradient-to-r from-yellow-50 to-yellow-100 p-6 rounded-lg border border-yellow-200">
                            <h4 class="font-bold mb-4 flex items-center text-lg">
                                <span class="text-yellow-600 mr-3 text-2xl">⚡</span> 
                                JavaScript (Fetch API)
                                <span class="tech-badge ml-auto px-3 py-1 text-xs">ES6+</span>
                            </h4>
                            <div class="relative">
                                <div class="code-block">const response = await fetch('https://your-domain.com/api/send-message', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer your_api_token_here'
  },
  body: JSON.stringify({
    to: '628123456789',
    message: 'Hello from JavaScript! 🚀'
  })
});

const data = await response.json();
console.log(data);</div>
                                <button class="copy-btn" onclick="copyToClipboard('const response = await fetch(\\'https://your-domain.com/api/send-message\\', {\\n  method: \\'POST\\',\\n  headers: {\\n    \\'Content-Type\\': \\'application/json\\',\\n    \\'Authorization\\': \\'Bearer your_api_token_here\\'\\n  },\\n  body: JSON.stringify({\\n    to: \\'628123456789\\',\\n    message: \\'Hello from JavaScript! 🚀\\'\\n  })\\n});\\n\\nconst data = await response.json();\\nconsole.log(data);')">Copy</button>
                            </div>
                        </div>

                        <!-- Python Example -->
                        <div class="bg-gradient-to-r from-blue-50 to-blue-100 p-6 rounded-lg border border-blue-200">
                            <h4 class="font-bold mb-4 flex items-center text-lg">
                                <span class="text-blue-600 mr-3 text-2xl">🐍</span> 
                                Python (Requests)
                                <span class="tech-badge ml-auto px-3 py-1 text-xs">Python 3.6+</span>
                            </h4>
                            <div class="relative">
                                <div class="code-block">import requests
import json

url = 'https://your-domain.com/api/send-message'
headers = {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer your_api_token_here'
}
data = {
    'to': '628123456789',
    'message': 'Hello from Python! 🐍'
}

response = requests.post(url, headers=headers, json=data)
result = response.json()
print(json.dumps(result, indent=2))</div>
                                <button class="copy-btn" onclick="copyToClipboard('import requests\\nimport json\\n\\nurl = \\'https://your-domain.com/api/send-message\\'\\nheaders = {\\n    \\'Content-Type\\': \\'application/json\\',\\n    \\'Authorization\\': \\'Bearer your_api_token_here\\'\\n}\\ndata = {\\n    \\'to\\': \\'628123456789\\',\\n    \\'message\\': \\'Hello from Python! 🐍\\'\\n}\\n\\nresponse = requests.post(url, headers=headers, json=data)\\nresult = response.json()\\nprint(json.dumps(result, indent=2))')">Copy</button>
                            </div>
                        </div>

                        <!-- PHP Example -->
                        <div class="bg-gradient-to-r from-purple-50 to-purple-100 p-6 rounded-lg border border-purple-200">
                            <h4 class="font-bold mb-4 flex items-center text-lg">
                                <span class="text-purple-600 mr-3 text-2xl">🐘</span> 
                                PHP (cURL)
                                <span class="tech-badge ml-auto px-3 py-1 text-xs">PHP 7.0+</span>
                            </h4>
                            <div class="relative">
                                <div class="code-block"><?php
$url = 'https://your-domain.com/api/send-message';
$data = array(
    'to' => '628123456789',
    'message' => 'Hello from PHP! 🐘'
);

$options = array(
    CURLOPT_URL => $url,
    CURLOPT_POST => true,
    CURLOPT_POSTFIELDS => json_encode($data),
    CURLOPT_HTTPHEADER => array(
        'Content-Type: application/json',
        'Authorization: Bearer your_api_token_here'
    ),
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_SSL_VERIFYPEER => true
);

$curl = curl_init();
curl_setopt_array($curl, $options);
$response = curl_exec($curl);
$httpCode = curl_getinfo($curl, CURLINFO_HTTP_CODE);
curl_close($curl);

$result = json_decode($response, true);
echo json_encode($result, JSON_PRETTY_PRINT);
?></div>
                                <button class="copy-btn" onclick="copyToClipboard('<?php\\n$url = \\'https://your-domain.com/api/send-message\\';\\n$data = array(\\n    \\'to\\' => \\'628123456789\\',\\n    \\'message\\' => \\'Hello from PHP! 🐘\\'\\n);\\n\\n$options = array(\\n    CURLOPT_URL => $url,\\n    CURLOPT_POST => true,\\n    CURLOPT_POSTFIELDS => json_encode($data),\\n    CURLOPT_HTTPHEADER => array(\\n        \\'Content-Type: application/json\\',\\n        \\'Authorization: Bearer your_api_token_here\\'\\n    ),\\n    CURLOPT_RETURNTRANSFER => true,\\n    CURLOPT_SSL_VERIFYPEER => true\\n);\\n\\n$curl = curl_init();\\ncurl_setopt_array($curl, $options);\\n$response = curl_exec($curl);\\n$httpCode = curl_getinfo($curl, CURLINFO_HTTP_CODE);\\ncurl_close($curl);\\n\\n$result = json_decode($response, true);\\necho json_encode($result, JSON_PRETTY_PRINT);\\n?>')">Copy</button>
                            </div>
                        </div>

                        <!-- Node.js Example -->
                        <div class="bg-gradient-to-r from-green-50 to-green-100 p-6 rounded-lg border border-green-200">
                            <h4 class="font-bold mb-4 flex items-center text-lg">
                                <span class="text-green-600 mr-3 text-2xl">🟢</span> 
                                Node.js (Axios)
                                <span class="tech-badge ml-auto px-3 py-1 text-xs">Node.js 14+</span>
                            </h4>
                            <div class="relative">
                                <div class="code-block">const axios = require('axios');

const sendMessage = async () => {
  try {
    const response = await axios.post(
      'https://your-domain.com/api/send-message',
      {
        to: '628123456789',
        message: 'Hello from Node.js! 🟢'
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer your_api_token_here'
        }
      }
    );
    
    console.log('Success:', response.data);
  } catch (error) {
    console.error('Error:', error.response?.data || error.message);
  }
};

sendMessage();</div>
                                <button class="copy-btn" onclick="copyToClipboard('const axios = require(\\'axios\\');\\n\\nconst sendMessage = async () => {\\n  try {\\n    const response = await axios.post(\\n      \\'https://your-domain.com/api/send-message\\',\\n      {\\n        to: \\'628123456789\\',\\n        message: \\'Hello from Node.js! 🟢\\'\\n      },\\n      {\\n        headers: {\\n          \\'Content-Type\\': \\'application/json\\',\\n          \\'Authorization\\': \\'Bearer your_api_token_here\\'\\n        }\\n      }\\n    );\\n    \\n    console.log(\\'Success:\\', response.data);\\n  } catch (error) {\\n    console.error(\\'Error:\\', error.response?.data || error.message);\\n  }\\n};\\n\\nsendMessage();')">Copy</button>
                            </div>
                        </div>
                    </div>
                </section>
            </div>
        </div>
    </div>

    <!-- Footer -->
    <footer class="bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white relative overflow-hidden">
        <div class="absolute inset-0 bg-[url('data:image/svg+xml,%3Csvg width=\"60\" height=\"60\" viewBox=\"0 0 60 60\" xmlns=\"http://www.w3.org/2000/svg\"%3E%3Cg fill=\"none\" fill-rule=\"evenodd\"%3E%3Cg fill=\"%23ffffff\" fill-opacity=\"0.03\"%3E%3Ccircle cx=\"30\" cy=\"30\" r=\"2\"/%3E%3C/g%3E%3C/g%3E%3C/svg%3E')] opacity-20"></div>
        <div class="max-w-7xl mx-auto px-6 py-16 relative z-10">
            <div class="text-center">
                <div class="mb-8">
                    <div class="inline-flex items-center justify-center w-16 h-16 bg-white/10 backdrop-blur-sm rounded-full mb-4 floating-element">
                        <span class="text-2xl">🚀</span>
                    </div>
                </div>
                <h3 class="text-3xl font-bold mb-4">Ready to get started?</h3>
                <p class="text-slate-300 mb-8 text-lg max-w-2xl mx-auto">
                    Join thousands of developers who are already using our WhatsApp Gateway API to power their applications
                </p>
                <div class="flex flex-col sm:flex-row gap-4 justify-center mb-12">
                    <a href="#" class="inline-flex items-center px-8 py-4 bg-white text-slate-900 rounded-full font-semibold hover:bg-slate-100 transition-all duration-300 hover:scale-105 hover:shadow-xl">
                        <span class="mr-2">🎯</span>
                        Go to Dashboard
                    </a>
                    <a href="#getting-started" class="inline-flex items-center px-8 py-4 bg-white/20 backdrop-blur-sm text-white rounded-full font-semibold hover:bg-white/30 transition-all duration-300 border border-white/30">
                        <span class="mr-2">📚</span>
                        Read Documentation
                    </a>
                </div>
                
                <!-- Features Grid -->
                <div class="grid md:grid-cols-4 gap-6 mb-12">
                    <div class="text-center">
                        <div class="text-2xl mb-2">⚡</div>
                        <div class="font-semibold mb-1">Lightning Fast</div>
                        <div class="text-sm text-slate-400">Sub-second message delivery</div>
                    </div>
                    <div class="text-center">
                        <div class="text-2xl mb-2">🔒</div>
                        <div class="font-semibold mb-1">Secure & Reliable</div>
                        <div class="text-sm text-slate-400">Enterprise-grade security</div>
                    </div>
                    <div class="text-center">
                        <div class="text-2xl mb-2">📊</div>
                        <div class="font-semibold mb-1">Real-time Analytics</div>
                        <div class="text-sm text-slate-400">Track delivery status</div>
                    </div>
                    <div class="text-center">
                        <div class="text-2xl mb-2">🌍</div>
                        <div class="font-semibold mb-1">Global Reach</div>
                        <div class="text-sm text-slate-400">Worldwide message delivery</div>
                    </div>
                </div>
            </div>
            
            <div class="border-t border-slate-700 pt-8 text-center text-slate-400">
                <div class="flex flex-col md:flex-row justify-between items-center">
                    <p>&copy; 2024 WhatsApp Gateway API. Built with ❤️ using Baileys.</p>
                    <div class="flex items-center space-x-4 mt-4 md:mt-0">
                        <span class="text-sm">Powered by</span>
                        <div class="flex items-center space-x-2">
                            <span class="tech-badge px-3 py-1 text-xs">Node.js</span>
                            <span class="tech-badge px-3 py-1 text-xs">Baileys</span>
                            <span class="tech-badge px-3 py-1 text-xs">Express.js</span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </footer>

    <script>
        function copyToClipboard(text) {
            // Decode HTML entities
            const textarea = document.createElement('textarea');
            textarea.innerHTML = text;
            const decodedText = textarea.value;
            
            navigator.clipboard.writeText(decodedText).then(() => {
                // Show success feedback
                const button = event.target;
                const originalText = button.textContent;
                button.textContent = 'Copied!';
                button.classList.add('copied');
                
                setTimeout(() => {
                    button.textContent = originalText;
                    button.classList.remove('copied');
                }, 2000);
            }).catch(err => {
                console.error('Failed to copy text: ', err);
            });
        }

        // Smooth scrolling for anchor links
        document.querySelectorAll('a[href^="#"]').forEach(anchor => {
            anchor.addEventListener('click', function (e) {
                e.preventDefault();
                const target = document.querySelector(this.getAttribute('href'));
                if (target) {
                    target.scrollIntoView({
                        behavior: 'smooth',
                        block: 'start'
                    });
                }
            });
        });

        // Intersection Observer for animations
        const observerOptions = {
            threshold: 0.1,
            rootMargin: '0px 0px -50px 0px'
        };

        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    entry.target.style.opacity = '1';
                    entry.target.style.transform = 'translateY(0)';
                }
            });
        }, observerOptions);

        // Observe all sections for scroll animations
        document.querySelectorAll('section').forEach(section => {
            section.style.opacity = '0';
            section.style.transform = 'translateY(20px)';
            section.style.transition = 'opacity 0.6s ease, transform 0.6s ease';
            observer.observe(section);
        });

        // Add loading animation
        window.addEventListener('load', () => {
            document.body.style.opacity = '1';
        });

        // Set initial opacity
        document.body.style.opacity = '0';
        document.body.style.transition = 'opacity 0.3s ease';
    </script>
</body>
</html>
  `);
});

// Catch all other routes
app.get('*', (req, res) => {
  console.log('🔄 Catch-all route, redirecting to main page');
  res.redirect('/');
});

// Error handling middleware
app.use((error, req, res, next) => {
  console.error('💥 Server error:', error);
  res.status(500).json({ success: false, error: 'Internal server error' });
});

// Jalankan server
app.listen(PORT, () => {
  console.log('🚀 =================================');
  console.log(`🚀 WhatsApp Gateway running at http://localhost:${PORT}`);
  console.log('🚀 Web Interface: http://localhost:' + PORT);
  console.log('🚀 API Documentation: http://localhost:' + PORT + '/api/docs');
  console.log('🚀 Login: admin / password123');
  console.log('🚀 =================================');
});

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('🛑 Shutting down gracefully...');
  if (sock && sock.logout) {
    try {
      await sock.logout();
      console.log('✅ WhatsApp disconnected');
    } catch (e) {
      console.log('⚠️ Logout on shutdown error:', e.message);
    }
  }
  process.exit(0);
});