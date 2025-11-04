// clear-wa-session.js - Script untuk clear session WhatsApp
// Jalankan dengan: node clear-wa-session.js

const fs = require('fs');
const path = require('path');

function clearWhatsAppSession() {
  try {
    const authPath = path.join(__dirname, 'auth');
    
    if (fs.existsSync(authPath)) {
      // Hapus semua file dalam folder auth
      const files = fs.readdirSync(authPath);
      
      console.log('🗑️ Menghapus file session WhatsApp...');
      files.forEach(file => {
        const filePath = path.join(authPath, file);
        fs.unlinkSync(filePath);
        console.log(`   ✅ Deleted: ${file}`);
      });
      
      // Hapus folder auth
      fs.rmdirSync(authPath);
      console.log('🗑️ Folder auth dihapus');
      
    } else {
      console.log('ℹ️ Folder auth tidak ditemukan');
    }
    
    console.log('✅ WhatsApp session berhasil dihapus!');
    console.log('🚀 Silakan jalankan server dengan: node app.js');
    
  } catch (error) {
    console.error('❌ Error clearing session:', error.message);
  }
}

// Konfirmasi sebelum hapus
const readline = require('readline');
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

rl.question('Apakah Anda yakin ingin menghapus session WhatsApp? (y/n): ', (answer) => {
  if (answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes') {
    clearWhatsAppSession();
  } else {
    console.log('❌ Operasi dibatalkan');
  }
  rl.close();
});