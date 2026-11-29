import { render, screen } from '@testing-library/react'
import { Sources } from '@/components/places/place-view/place-sections'
import type { PlaceWithRelations } from '@/types/database'

const carouselSource = (id: string, index: number) => ({
  id,
  type: 'screenshot',
  uri: `https://private.example.test/slide-${index}.jpg`,
  ocrText: null,
  createdAt: '2026-11-29T10:00:00.000Z',
  meta: {
    platform: 'TikTok',
    title: 'Lisbon hotel tour',
    tiktokPhotoImport: {
      postId: '123',
      postUrl: 'https://www.tiktok.com/@creator/photo/123',
      handle: 'creator',
      index,
    },
  },
})

it('groups carousel slides and shows a link caption instead of internal extraction text', () => {
  const place = {
    sources: [
      carouselSource('src_slide_1', 0),
      carouselSource('src_slide_2', 1),
      {
        id: 'src_instagram_link',
        type: 'url',
        uri: 'https://www.instagram.com/reel/C5abc/',
        ocrText: 'Pasted caption:\nFind specific venues only; use city as context.',
        createdAt: '2026-11-29T10:00:00.000Z',
        meta: {
          link: {
            platform: 'instagram',
            kind: 'instagram-reel',
            canonicalUrl: 'https://www.instagram.com/reel/C5abc/',
            captionText: 'Stay at Casa Azul in Lisbon.',
            details: { caption: 'Fallback caption should not win.' },
          },
        },
      },
    ],
  } as unknown as PlaceWithRelations

  render(<Sources place={place} />)

  expect(screen.getByText('TikTok post · 2 photos')).toBeInTheDocument()
  expect(screen.queryByText('Lisbon hotel tour')).not.toBeInTheDocument()
  expect(screen.getByText('Instagram reel')).toBeInTheDocument()
  expect(screen.getByText('“Stay at Casa Azul in Lisbon.”')).toBeInTheDocument()
  expect(screen.queryByText(/Pasted caption:/)).not.toBeInTheDocument()
})
