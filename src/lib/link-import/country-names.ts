/**
 * Country names as they appear in hashtags, so #mexico or #albania can be read
 * as discovery metadata instead of a place. Deliberately independent of the
 * Explore flag map, whose keys are only the names the pipeline already stored.
 */
const COUNTRY_NAMES = [
  'Afghanistan', 'Albania', 'Algeria', 'Andorra', 'Angola', 'Antigua and Barbuda',
  'Argentina', 'Armenia', 'Australia', 'Austria', 'Azerbaijan',
  'Bahamas', 'The Bahamas', 'Bahrain', 'Bangladesh', 'Barbados', 'Belarus', 'Belgium',
  'Belize', 'Benin', 'Bhutan', 'Bolivia', 'Bosnia and Herzegovina', 'Botswana', 'Brazil',
  'Brunei', 'Brunei Darussalam', 'Bulgaria', 'Burkina Faso', 'Burundi',
  'Cabo Verde', 'Cape Verde', 'Cambodia', 'Cameroon', 'Canada', 'Central African Republic',
  'Chad', 'Chile', 'China', 'Colombia', 'Comoros', 'Congo', 'Republic of the Congo',
  'Democratic Republic of the Congo', 'DR Congo', 'Costa Rica', "Côte d'Ivoire", 'Ivory Coast',
  'Croatia', 'Cuba', 'Cyprus', 'Czechia', 'Czech Republic',
  'Denmark', 'Djibouti', 'Dominica', 'Dominican Republic',
  'Ecuador', 'Egypt', 'El Salvador', 'Equatorial Guinea', 'Eritrea', 'Estonia', 'Eswatini',
  'Swaziland', 'Ethiopia',
  'Fiji', 'Finland', 'France',
  'Gabon', 'Gambia', 'The Gambia', 'Georgia', 'Germany', 'Ghana', 'Greece', 'Grenada',
  'Guatemala', 'Guinea', 'Guinea-Bissau', 'Guyana',
  'Haiti', 'Honduras', 'Hungary',
  'Iceland', 'India', 'Indonesia', 'Iran', 'Iraq', 'Ireland', 'Israel', 'Italy',
  'Jamaica', 'Japan', 'Jordan',
  'Kazakhstan', 'Kenya', 'Kiribati', 'Kosovo', 'Kuwait', 'Kyrgyzstan',
  'Laos', 'Lao', "Lao PDR", 'Latvia', 'Lebanon', 'Lesotho', 'Liberia', 'Libya',
  'Liechtenstein', 'Lithuania', 'Luxembourg',
  'Madagascar', 'Malawi', 'Malaysia', 'Maldives', 'Mali', 'Malta', 'Marshall Islands',
  'Mauritania', 'Mauritius', 'Mexico', 'Micronesia', 'Moldova', 'Monaco', 'Mongolia',
  'Montenegro', 'Morocco', 'Mozambique', 'Myanmar', 'Burma',
  'Namibia', 'Nauru', 'Nepal', 'Netherlands', 'The Netherlands', 'Holland', 'New Zealand',
  'Nicaragua', 'Niger', 'Nigeria', 'North Korea', 'DPRK', 'North Macedonia', 'Macedonia', 'Norway',
  'Oman',
  'Pakistan', 'Palau', 'Palestine', 'Panama', 'Papua New Guinea', 'Paraguay', 'Peru',
  'Philippines', 'The Philippines', 'Poland', 'Portugal',
  'Qatar',
  'Romania', 'Russia', 'Russian Federation', 'Rwanda',
  'Saint Kitts and Nevis', 'St Kitts and Nevis', 'Saint Lucia', 'St Lucia',
  'Saint Vincent and the Grenadines', 'St Vincent and the Grenadines',
  'Samoa', 'San Marino', 'Sao Tome and Principe', 'Saudi Arabia', 'Senegal', 'Serbia',
  'Seychelles', 'Sierra Leone', 'Singapore', 'Slovakia', 'Slovenia', 'Solomon Islands',
  'Somalia', 'South Africa', 'South Korea', 'Korea', 'Republic of Korea', 'South Sudan',
  'Spain', 'Sri Lanka', 'Sudan', 'Suriname', 'Sweden', 'Switzerland', 'Syria',
  'Taiwan', 'Tajikistan', 'Tanzania', 'Thailand', 'Timor-Leste', 'East Timor', 'Togo',
  'Tonga', 'Trinidad and Tobago', 'Tunisia', 'Turkey', 'Türkiye', 'Turkmenistan', 'Tuvalu',
  'Uganda', 'Ukraine', 'United Arab Emirates', 'UAE', 'United Kingdom', 'UK', 'Great Britain',
  'Britain', 'England', 'Scotland', 'Wales', 'Northern Ireland', 'United States',
  'United States of America', 'USA', 'US', 'America', 'Uruguay', 'Uzbekistan',
  'Vanuatu', 'Vatican', 'Vatican City', 'Holy See', 'Venezuela', 'Vietnam', 'Viet Nam',
  'Yemen',
  'Zambia', 'Zimbabwe',
];

function normalize(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

const COUNTRY_KEYS = new Set(COUNTRY_NAMES.map(normalize));

/** Whether a name is a country name, ignoring case, spacing, and punctuation. */
export function isCountryName(name: string): boolean {
  const key = normalize(name);
  return key.length > 0 && COUNTRY_KEYS.has(key);
}
