-- Configure offer-proofs bucket with file size limit and allowed MIME types

-- Create bucket if it doesn't exist (idempotent)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'offer-proofs',
  'offer-proofs',
  true, -- PUBLIC bucket so signed URLs work properly
  5242880, -- 5MB in bytes
  ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
)
ON CONFLICT (id) 
DO UPDATE SET
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']::text[],
  public = true; -- PUBLIC for signed URLs

-- Add comment
COMMENT ON COLUMN storage.buckets.file_size_limit IS 'Maximum file size in bytes (5MB for offer-proofs)';
COMMENT ON COLUMN storage.buckets.allowed_mime_types IS 'Allowed MIME types (JPEG, PNG, WebP for offer-proofs)';
