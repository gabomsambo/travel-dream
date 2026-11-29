import { NextRequest, NextResponse } from 'next/server';
import { requireAuthForApi, isAuthError } from '@/lib/auth-helpers';
import { GOOGLE_PLACES_LANGUAGE } from '@/lib/city-names';
import { reserveSpend, SpendLimitError } from '@/lib/spend-guard';

interface PlacePrediction {
  place_id: string;
  description: string;
  structured_formatting: {
    main_text: string;
    secondary_text: string;
  };
}

interface AutocompleteResponse {
  predictions: PlacePrediction[];
  status: string;
  error_message?: string;
}

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuthForApi();
    const input = request.nextUrl.searchParams.get('input');
    const sessionToken = request.nextUrl.searchParams.get('sessionToken');

    if (!input || input.length < 2 || input.length > 200) {
      return NextResponse.json({ predictions: [] });
    }
    if (!sessionToken || sessionToken.length > 128) {
      return NextResponse.json({ error: 'sessionToken is required' }, { status: 400 });
    }

    const apiKey = process.env.GOOGLE_PLACES_API_KEY;
    if (!apiKey) {
      console.error('GOOGLE_PLACES_API_KEY not configured');
      return NextResponse.json(
        { error: 'Google Places API not configured' },
        { status: 500 }
      );
    }

    const params = new URLSearchParams({
      input,
      key: apiKey,
      types: 'establishment|geocode',
      // Same language as Place Details, so the picker and the saved city agree.
      language: GOOGLE_PLACES_LANGUAGE,
    });

    params.append('sessiontoken', sessionToken);

    await reserveSpend('places-autocomplete', user.id);
    const response = await fetch(
      `https://maps.googleapis.com/maps/api/place/autocomplete/json?${params}`
    );

    if (!response.ok) {
      throw new Error(`Google API error: ${response.status}`);
    }

    const data: AutocompleteResponse = await response.json();

    if (data.status !== 'OK' && data.status !== 'ZERO_RESULTS') {
      console.error('Google Places API error:', data.status, data.error_message);
      return NextResponse.json(
        { error: data.error_message || 'Places API error' },
        { status: 400 }
      );
    }

    const predictions = (data.predictions || []).map(p => ({
      place_id: p.place_id,
      description: p.description,
      structured_formatting: p.structured_formatting,
    }));

    return NextResponse.json({ predictions });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    if (error instanceof SpendLimitError) {
      return NextResponse.json({ error: 'Request failed' }, { status: error.code === 'limit' ? 429 : 503 });
    }
    console.error('Error calling Google Places Autocomplete:', error);
    return NextResponse.json(
      { error: 'Failed to fetch place suggestions' },
      { status: 500 }
    );
  }
}
