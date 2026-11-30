-- Configure offer-proofs bucket with file size limit and allowed MIME types

-- Set 5MB file size limit and restrict to image types only
UPDATE storage.buckets
SET 
  file_size_limit = 5242880, -- 5MB in bytes
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
WHERE id = 'offer-proofs';

-- Add comment
COMMENT ON COLUMN storage.buckets.file_size_limit IS 'Maximum file size in bytes (5MB for offer-proofs)';
COMMENT ON COLUMN storage.buckets.allowed_mime_types IS 'Allowed MIME types (JPEG, PNG, WebP for offer-proofs)';
