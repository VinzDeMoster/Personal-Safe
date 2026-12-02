-- Jalankan di Supabase Dashboard -> SQL Editor.
-- Buat bucket private bernama "brankas" terlebih dahulu.
-- Firebase project ID dari firebase-config.js: privateweb-721db
-- Policy memakai role anon karena Firebase ID token bawaan tidak memiliki claim role.
-- Akses tetap dibatasi dengan UID, issuer, dan audience token Firebase.

create policy "Firebase user can list own vault files"
on storage.objects for select to anon
using (
  bucket_id = 'brankas'
  and (storage.foldername(name))[1] = 'vault'
  and (storage.foldername(name))[2] = (auth.jwt() ->> 'sub')
  and auth.jwt() ->> 'iss' = 'https://securetoken.google.com/privateweb-721db'
  and auth.jwt() ->> 'aud' = 'privateweb-721db'
);

create policy "Firebase user can upload own vault files"
on storage.objects for insert to anon
with check (
  bucket_id = 'brankas'
  and (storage.foldername(name))[1] = 'vault'
  and (storage.foldername(name))[2] = (auth.jwt() ->> 'sub')
  and auth.jwt() ->> 'iss' = 'https://securetoken.google.com/privateweb-721db'
  and auth.jwt() ->> 'aud' = 'privateweb-721db'
);

create policy "Firebase user can delete own vault files"
on storage.objects for delete to anon
using (
  bucket_id = 'brankas'
  and (storage.foldername(name))[1] = 'vault'
  and (storage.foldername(name))[2] = (auth.jwt() ->> 'sub')
  and auth.jwt() ->> 'iss' = 'https://securetoken.google.com/privateweb-721db'
  and auth.jwt() ->> 'aud' = 'privateweb-721db'
);
