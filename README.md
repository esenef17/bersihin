# Bersihin

Web app ringan untuk mencari dan menghapus salinan file yang isinya identik.
Semua pembacaan, hash, dan perbandingan dilakukan di browser pengguna. Tidak ada backend, akun, analytics, atau upload file. CSP melarang koneksi fetch/XHR/WebSocket (`connect-src 'none'`). Aset font disajikan dari situs yang sama.

## Pakai di HP

1. Buka situs lewat browser utama, bukan browser dalam Telegram.
2. Pilih folder dan izinkan akses baca/ubah jika browser menyediakannya.
3. Buka grup duplikat. Pilih salinan yang disimpan; centang salinan lain yang akan dihapus.
4. Baca peringatan dan konfirmasi. Penghapusan permanen, tidak menyediakan undo/Trash.

Hanya folder yang dipilih beserta subfoldernya yang dipindai, bukan seluruh isi HP. Ukuran minimum dapat diubah sebelum pemindaian. Folder tersembunyi, `node_modules`, `cache`, dan `_cache` dilewati. Folder/file tak terbaca dilaporkan agar hasil tidak dianggap lengkap.

## Dukungan browser dan batasan

Akses tulis membutuhkan HTTPS, picker folder `showDirectoryPicker({mode:'readwrite'})`, dan izin pengguna. Dukungan dideteksi pada perangkat, bukan diasumsikan dari nama browser. Pada browser tanpa API tersebut, pilihan folder/file memakai mode **hanya pindai**: simpan daftar JSON lalu hapus lewat aplikasi File. Mode baca-saja tidak menawarkan tombol hapus otomatis.

Rujukan primer:
- https://developer.chrome.com/docs/capabilities/web-apis/file-system-access
- https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker
- https://developer.mozilla.org/en-US/docs/Web/API/FileSystemDirectoryHandle/removeEntry

Foto mirip, video versi kompresi, dan file yang berbeda isinya tidak digolongkan duplikat. Salinan identik di folder aplikasi/proyek belum tentu aman dihapus karena aplikasi bisa merujuk path tertentu.

## Pemeriksaan sebelum hapus

Ukuran -> hash awal/akhir -> hash seluruh file secara bertahap. Hash penuh adalah SHA-256 atas rangkaian hash SHA-256 potongan 4 MiB, bukan checksum SHA-256 standar berkas. Buffer data dibatasi per potongan.

Saat pengguna mengonfirmasi hapus, app meminta kembali izin tulis, membaca ulang salinan yang dipertahankan serta target, mencocokkan hash hasil scan, membandingkan byte demi byte, dan memeriksa perubahan metadata. File dihapus lewat `parentDirectory.removeEntry(name)` lalu keberadaan entry dibaca kembali. Kegagalan tetap ditampilkan; satu salinan tidak dapat dicentang untuk dihapus. Perubahan filesystem dari aplikasi lain tetap dapat berpacu dengan operasi browser; hindari mengedit/memindahkan file selama proses dan cadangkan data penting.

## Jalankan lokal dan tes

Tidak perlu build. Sajikan direktori ini lewat server HTTP lokal atau hosting HTTPS statis. Untuk development:

```sh
python3 -m http.server 8080
npm install
CHROME_BIN=/usr/bin/chromium npm test
```

Tes browser memakai Puppeteer dan Chromium yang terpasang lokal. Fixture dibuat pada filesystem privat browser (OPFS), **bukan** data pengguna. Picker diganti dengan handle fixture; pembacaan, penulisan, dan penghapusan memakai API filesystem native browser. Penolakan izin dan kegagalan I/O diinjeksi khusus pada skenario error. Tes tersebut tidak menggantikan pengujian pemilih folder Android/Safari atau izin document-provider di HP nyata.

Font Manrope disertakan di `fonts/` dengan lisensi SIL Open Font License (`fonts/OFL.txt`).
