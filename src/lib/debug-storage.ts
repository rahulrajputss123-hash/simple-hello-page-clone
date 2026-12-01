/**
 * Debug utility to test storage bucket access and signed URL generation
 * Remove this file after debugging
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";

export async function debugStorageAccess() {
  const logs: string[] = [];
  
  try {
    // 1. Check if bucket exists
    logs.push("=== CHECKING BUCKET ===");
    const { data: buckets, error: bucketsError } = await supabaseAdmin.storage.listBuckets();
    
    if (bucketsError) {
      logs.push(`❌ Error listing buckets: ${bucketsError.message}`);
    } else {
      const offerProofsBucket = buckets?.find(b => b.id === 'offer-proofs');
      if (offerProofsBucket) {
        logs.push(`✅ Bucket found: ${JSON.stringify(offerProofsBucket, null, 2)}`);
      } else {
        logs.push(`❌ Bucket 'offer-proofs' not found`);
        logs.push(`Available buckets: ${buckets?.map(b => b.id).join(', ')}`);
      }
    }
    
    // 2. List files in bucket
    logs.push("\n=== LISTING FILES ===");
    const { data: files, error: listError } = await supabaseAdmin.storage
      .from('offer-proofs')
      .list('', { limit: 5 });
    
    if (listError) {
      logs.push(`❌ Error listing files: ${listError.message}`);
    } else {
      logs.push(`✅ Found ${files?.length || 0} files/folders in root`);
      if (files && files.length > 0) {
        files.forEach(file => {
          logs.push(`  - ${file.name} (${file.metadata?.size || 0} bytes)`);
        });
      }
    }
    
    // 3. Try to get a file path from database
    logs.push("\n=== CHECKING DATABASE PATHS ===");
    const { data: submissions, error: dbError } = await supabaseAdmin
      .from('campaign_submissions')
      .select('id, proof_paths')
      .not('proof_paths', 'is', null)
      .limit(3);
    
    if (dbError) {
      logs.push(`❌ Error querying submissions: ${dbError.message}`);
    } else {
      logs.push(`✅ Found ${submissions?.length || 0} submissions with proof_paths`);
      if (submissions && submissions.length > 0) {
        submissions.forEach(sub => {
          const paths = Array.isArray(sub.proof_paths) ? sub.proof_paths : [];
          logs.push(`  Submission ${sub.id}: ${paths.length} files`);
          paths.forEach((path: string) => {
            logs.push(`    - ${path}`);
          });
        });
        
        // 4. Try to generate signed URL for first path
        const firstSubmission = submissions[0];
        const paths = Array.isArray(firstSubmission.proof_paths) ? firstSubmission.proof_paths : [];
        if (paths.length > 0) {
          const testPath = paths[0];
          
          logs.push(`\n=== TESTING SIGNED URL ===`);
          logs.push(`Testing path: ${testPath}`);
          
          const { data: signedData, error: signError } = await supabaseAdmin.storage
            .from('offer-proofs')
            .createSignedUrl(testPath, 60);
          
          if (signError) {
            logs.push(`❌ Error creating signed URL: ${signError.message}`);
          } else if (signedData) {
            logs.push(`✅ Signed URL created successfully`);
            logs.push(`URL: ${signedData.signedUrl?.substring(0, 100)}...`);
            
            // Try to fetch the URL
            try {
              const response = await fetch(signedData.signedUrl || '');
              logs.push(`✅ Fetch status: ${response.status} ${response.statusText}`);
              logs.push(`Content-Type: ${response.headers.get('content-type')}`);
            } catch (fetchError) {
              logs.push(`❌ Fetch error: ${fetchError}`);
            }
          } else {
            logs.push(`❌ No signed URL data returned`);
          }
        }
      }
    }
    
    // 5. Test createSignedUrls (batch)
    if (submissions && submissions.length > 0) {
      const allPaths: string[] = [];
      submissions.forEach(sub => {
        const paths = Array.isArray(sub.proof_paths) ? sub.proof_paths : [];
        allPaths.push(...paths);
      });
      
      if (allPaths.length > 0) {
        logs.push(`\n=== TESTING BATCH SIGNED URLS ===`);
        logs.push(`Testing ${allPaths.length} paths`);
        
        const { data: batchUrls, error: batchError } = await supabaseAdmin.storage
          .from('offer-proofs')
          .createSignedUrls(allPaths, 60);
        
        if (batchError) {
          logs.push(`❌ Batch error: ${batchError.message}`);
        } else if (batchUrls) {
          logs.push(`✅ Batch returned ${batchUrls.length} results`);
          batchUrls.forEach((result, idx) => {
            if (result.error) {
              logs.push(`  [${idx}] ❌ ${allPaths[idx]}: ${result.error}`);
            } else {
              logs.push(`  [${idx}] ✅ ${allPaths[idx]}: URL generated`);
            }
          });
        }
      }
    }
    
  } catch (error) {
    logs.push(`\n❌ UNEXPECTED ERROR: ${error}`);
    logs.push(`Stack: ${error instanceof Error ? error.stack : 'No stack'}`);
  }
  
  return logs.join('\n');
}
