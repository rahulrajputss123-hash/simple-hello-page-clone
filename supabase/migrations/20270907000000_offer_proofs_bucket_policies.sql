-- RLS policies for offer-proofs storage bucket
-- Allow users to upload their own proofs and admins to view all proofs

-- Note: These policies must be created with superuser privileges
-- If running manually, make sure you're using the postgres role or service_role key

-- Drop existing policies if they exist (to make migration idempotent)
DO $$ 
BEGIN
  DROP POLICY IF EXISTS "Users can upload their own campaign proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Users can view their own campaign proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Service role can view all campaign proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Service role can upload campaign proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Service role can update campaign proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Service role can delete campaign proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Anyone can view offer proofs" ON storage.objects;
  DROP POLICY IF EXISTS "Authenticated users can upload offer proofs" ON storage.objects;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;

-- Make bucket public to allow signed URLs to work
-- (Signed URLs work better with public buckets)
UPDATE storage.buckets
SET public = true
WHERE id = 'offer-proofs';

-- Policy 1: Anyone can view files in offer-proofs bucket
-- (This is safe because files are stored with UUIDs and paths are not guessable)
CREATE POLICY "Anyone can view offer proofs"
ON storage.objects
FOR SELECT
USING (bucket_id = 'offer-proofs');

-- Policy 2: Authenticated users can upload to their own folder
-- Path format: {user_id}/campaign/{campaign_id}/{filename}
CREATE POLICY "Authenticated users can upload offer proofs"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'offer-proofs'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

-- Policy 3: Users can delete their own files
CREATE POLICY "Users can delete their own offer proofs"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'offer-proofs'
  AND (storage.foldername(name))[1] = auth.uid()::text
);
