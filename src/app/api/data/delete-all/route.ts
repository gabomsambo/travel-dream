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
import { del } from '@vercel/blob'
import { isAllowedBlobUrl } from '@/lib/blob-url'
import { deleteTikTokImportsForUser, deleteTikTokPrivateBlobs, isPrivateBlobUrl } from '@/lib/tiktok-private-blob'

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

    // Clean up blobs AFTER transaction commits (best-effort, one request per store)
    const uniqueUrls = [...new Set(blobUrls)]
    const privateUrls = uniqueUrls.filter((url) => isPrivateBlobUrl(url))
    const publicUrls = uniqueUrls.filter((url) => !isPrivateBlobUrl(url) && isAllowedBlobUrl(url))

    if (publicUrls.length > 0) {
      try {
        await del(publicUrls)
      } catch (error) {
        console.warn(`[delete-all] Public blob cleanup failed (${publicUrls.length} URLs)`, error)
      }
    }

    if (privateUrls.length > 0) {
      try {
        const outcome = await deleteTikTokPrivateBlobs(privateUrls)
        if (outcome.status === 'skipped') {
          console.warn(`[delete-all] Skipped private TikTok blob cleanup (${outcome.count} URLs): ${outcome.reason}`)
        }
      } catch (error) {
        console.warn(`[delete-all] Private TikTok blob cleanup failed (${privateUrls.length} URLs)`, error)
      }
    }

    // Imported TikTok photos are uploaded before the rows that name them, so an
    // import cut off in between leaves objects no row above could list. Sweep
    // the user's own import prefix so those go too.
    try {
      const swept = await deleteTikTokImportsForUser(user.id)
      if (swept.status === 'skipped') {
        console.warn(`[delete-all] Skipped the TikTok import sweep: ${swept.reason}`)
      }
    } catch (error) {
      console.warn('[delete-all] TikTok import sweep failed', error)
    }

    return NextResponse.json({
      success: true,
      message: 'All your data deleted successfully'
    })
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    console.error('Delete all data error:', error)
    return NextResponse.json(
      { error: 'Failed to delete data' },
      { status: 500 }
    )
  }
}
