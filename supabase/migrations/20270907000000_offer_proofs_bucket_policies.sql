-- RLS policies for offer-proofs storage bucket
-- Allow users to upload their own proofs and admins to view all proofs

-- Enable RLS on storage.objects for offer-proofs bucket
-- (RLS is controlled per-bucket through policies)

-- Policy 1: Users can INSERT their own files
-- Path format: {user_id}/campaign/{campaign_id}/{filename}
CREATE POLICY "Users can upload their own campaign proofs"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'offer-proofs'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

-- Policy 2: Users can SELECT (read) their own uploaded files
CREATE POLICY "Users can view their own campaign proofs"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'offer-proofs'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

-- Policy 3: Service role (admin/server) can SELECT all files
-- This allows createSignedUrls to work for admins
CREATE POLICY "Service role can view all campaign proofs"
ON storage.objects
FOR SELECT
TO service_role
USING (bucket_id = 'offer-proofs');

-- Policy 4: Service role can INSERT (for future admin uploads if needed)
CREATE POLICY "Service role can upload campaign proofs"
ON storage.objects
FOR INSERT
TO service_role
WITH CHECK (bucket_id = 'offer-proofs');

-- Policy 5: Service role can UPDATE (for future modifications if needed)
CREATE POLICY "Service role can update campaign proofs"
ON storage.objects
FOR UPDATE
TO service_role
USING (bucket_id = 'offer-proofs')
WITH CHECK (bucket_id = 'offer-proofs');

-- Policy 6: Service role can DELETE (for cleanup)
CREATE POLICY "Service role can delete campaign proofs"
ON storage.objects
FOR DELETE
TO service_role
USING (bucket_id = 'offer-proofs');

-- Add comment explaining the policy structure
COMMENT ON TABLE storage.objects IS 'Storage objects with RLS policies per bucket. offer-proofs allows users to upload/view own files, service_role has full access.';
