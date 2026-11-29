import { NextResponse } from 'next/server'
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers'
import { forUser } from '@/lib/tenant-db'
import { sql } from 'drizzle-orm'
import {
  places,
  sources,
  collections,
  placesToCollections,
  sourcesToPlaces,
  mergeLogs,
  uploadSessions,
  dismissedDuplicates,
  attachments
} from '@/db/schema'
import { getBlobUrlsReferencedByAnyTenant, releaseBlobsIfUnreferencedByAnyTenant } from '@/lib/shared-blob'
import { deleteTikTokImportsForUser } from '@/lib/tiktok-private-blob'

export const dynamic = 'force-dynamic'

export async function DELETE() {
  try {
    const user = await requireAuthForApi()

    // Collect blob URLs BEFORE deleting records
    const blobUrls: string[] = []

    await forUser(user.id).transaction(async (tx) => {
      // Source URIs, plus the thumbnails their meta names. A thumbnail is
      // recorded in the source meta, and the attachment carries it only when
      // the source created a new place: a photo linked to an existing place is
      // named by the source row alone.
      const userSources = await tx.selectFields(sources, {
        uri: sources.uri,
        massUploadThumbnail: sql<string | null>`json_extract(${sources.meta}, '$.massUpload.thumbnailUrl')`,
        uploadInfoThumbnail: sql<string | null>`json_extract(${sources.meta}, '$.uploadInfo.thumbnailPath')`,
      })
      blobUrls.push(
        ...userSources
          .flatMap((s) => [s.uri, s.massUploadThumbnail, s.uploadInfoThumbnail])
          .filter((u): u is string => !!u && u.startsWith('https://'))
      )

      const userAttachments = await tx.selectFieldsVia(attachments, {
        uri: attachments.uri,
        thumbnailUri: attachments.thumbnailUri,
      })
      blobUrls.push(
        ...userAttachments.map(a => a.uri).filter(u => u?.startsWith('https://')),
        ...userAttachments.map(a => a.thumbnailUri).filter((u): u is string => !!u && u.startsWith('https://'))
      )

      const userCollections = await tx.selectFields(collections, {
        coverImageUrl: collections.coverImageUrl,
      })
      blobUrls.push(
        ...userCollections
          .map((collection) => collection.coverImageUrl)
          .filter((url): url is string => !!url && url.startsWith('https://'))
      )

      // Children first. Junctions and merge logs have no user_id; the scope
      // follows the source, the collection, or the surviving place. Dismissals
      // belong to the caller even when they name a place that is already gone,
      // and a row someone else stored against one of these places stays.
      await tx.deleteVia(sourcesToPlaces)
      await tx.deleteVia(placesToCollections)
      await tx.deleteVia(mergeLogs)
      await tx.deleteFrom(dismissedDuplicates)
      await tx.deleteFrom(uploadSessions)
      await tx.deleteFrom(places)
      await tx.deleteFrom(sources)
      await tx.deleteFrom(collections)
    })

    // Clean up blobs AFTER transaction commits. Each URL gets a cross-tenant
    // reference check because a caller may have saved another user's public URL.
    const uniqueUrls = [...new Set(blobUrls)]
    try {
      await releaseBlobsIfUnreferencedByAnyTenant(uniqueUrls, {}, '[delete-all]')
    } catch {
      console.warn('[delete-all] Blob cleanup failed')
    }

    // Imported TikTok photos are uploaded before the rows that name them, so an
    // import cut off in between leaves objects no row above could list. Sweep
    // the user's own import prefix so those go too.
    try {
      const swept = await deleteTikTokImportsForUser(user.id, getBlobUrlsReferencedByAnyTenant)
      if (swept.status === 'skipped') {
        console.warn(`[delete-all] Skipped the TikTok import sweep: ${swept.reason}`)
      }
    } catch {
      console.warn('[delete-all] TikTok import sweep failed')
    }

    return NextResponse.json({
      success: true,
      message: 'All your data deleted successfully'
    })
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    console.error('Delete all data request failed')
    return NextResponse.json(
      { error: 'Failed to delete data' },
      { status: 500 }
    )
  }
}
