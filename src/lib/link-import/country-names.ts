/**
 * Country names as they appear in hashtags, so #mexico or #albania can be read
 * as discovery metadata instead of a place. Deliberately independent of the
 * Explore flag map, whose keys are only the names the pipeline already stored.
 */
const COUNTRY_NAMES = [
  'Afghanistan', 'Åland Islands', 'Aland Islands', 'Albania', 'Algeria', 'American Samoa',
  'Andorra', 'Angola', 'Anguilla', 'Antarctica', 'Antigua and Barbuda',
  'Argentina', 'Armenia', 'Aruba', 'Australia', 'Austria', 'Azerbaijan',
  'Bahamas', 'The Bahamas', 'Bahrain', 'Bangladesh', 'Barbados', 'Belarus', 'Belgium',
  'Belize', 'Benin', 'Bermuda', 'Bhutan', 'Bolivia', 'Bonaire', 'Sint Eustatius', 'Saba',
  'Bosnia and Herzegovina', 'Botswana', 'Bouvet Island', 'Brazil',
  'British Indian Ocean Territory', 'British Virgin Islands', 'Virgin Islands (British)',
  'Brunei', 'Brunei Darussalam', 'Bulgaria', 'Burkina Faso', 'Burundi',
  'Cabo Verde', 'Cape Verde', 'Cambodia', 'Cameroon', 'Canada', 'Cayman Islands',
  'Central African Republic', 'Chad', 'Chile', 'China', 'Christmas Island',
  'Cocos (Keeling) Islands', 'Colombia', 'Comoros', 'Congo', 'Republic of the Congo',
  'Democratic Republic of the Congo', 'DR Congo', 'Cook Islands', 'Costa Rica',
  "Côte d'Ivoire", 'Ivory Coast', 'Croatia', 'Cuba', 'Curaçao', 'Curacao', 'Cyprus',
  'Czechia', 'Czech Republic',
  'Denmark', 'Djibouti', 'Dominica', 'Dominican Republic',
  'Ecuador', 'Egypt', 'El Salvador', 'Equatorial Guinea', 'Eritrea', 'Estonia', 'Eswatini',
  'Swaziland', 'Ethiopia', 'Falkland Islands', 'Faroe Islands',
  'Fiji', 'Finland', 'France', 'French Guiana', 'French Polynesia', 'French Southern Territories',
  'Gabon', 'Gambia', 'The Gambia', 'Georgia', 'Germany', 'Ghana', 'Gibraltar', 'Greece',
  'Greenland', 'Grenada', 'Guadeloupe', 'Guam',
  'Guatemala', 'Guinea', 'Guinea-Bissau', 'Guyana',
  'Haiti', 'Heard Island and McDonald Islands', 'Honduras', 'Hong Kong', 'Hungary',
  'Iceland', 'India', 'Indonesia', 'Iran', 'Iraq', 'Ireland', 'Isle of Man', 'Israel', 'Italy',
  'Jamaica', 'Japan', 'Jersey', 'Jordan',
  'Kazakhstan', 'Kenya', 'Kiribati', 'Kosovo', 'Kuwait', 'Kyrgyzstan',
  'Laos', 'Lao', "Lao PDR", 'Latvia', 'Lebanon', 'Lesotho', 'Liberia', 'Libya',
  'Liechtenstein', 'Lithuania', 'Luxembourg', 'Macao', 'Macau',
  'Madagascar', 'Malawi', 'Malaysia', 'Maldives', 'Mali', 'Malta', 'Marshall Islands',
  'Martinique', 'Mauritania', 'Mauritius', 'Mayotte', 'Mexico', 'Micronesia', 'Moldova',
  'Monaco', 'Mongolia', 'Montenegro', 'Montserrat', 'Morocco', 'Mozambique', 'Myanmar', 'Burma',
  'Namibia', 'Nauru', 'Nepal', 'Netherlands', 'The Netherlands', 'Holland',
  'New Caledonia', 'New Zealand',
  'Nicaragua', 'Niger', 'Nigeria', 'Niue', 'Norfolk Island', 'North Korea', 'DPRK',
  'North Macedonia', 'Macedonia', 'Northern Mariana Islands', 'Norway',
  'Oman',
  'Pakistan', 'Palau', 'Palestine', 'Panama', 'Papua New Guinea', 'Paraguay', 'Peru',
  'Philippines', 'The Philippines', 'Pitcairn Islands', 'Poland', 'Portugal', 'Puerto Rico',
  'Qatar', 'Réunion', 'Reunion',
  'Romania', 'Russia', 'Russian Federation', 'Rwanda',
  'Saint Barthélemy', 'Saint Barthelemy', 'Saint Helena',
  'Saint Helena, Ascension and Tristan da Cunha',
  'Saint Kitts and Nevis', 'St Kitts and Nevis', 'Saint Lucia', 'St Lucia',
  'Saint Martin', 'Saint Martin (French part)', 'Saint Pierre and Miquelon',
  'Saint Vincent and the Grenadines', 'St Vincent and the Grenadines',
  'Samoa', 'San Marino', 'Sao Tome and Principe', 'Saudi Arabia', 'Senegal', 'Serbia',
  'Seychelles', 'Sierra Leone', 'Singapore', 'Sint Maarten', 'Sint Maarten (Dutch part)',
  'Slovakia', 'Slovenia', 'Solomon Islands',
  'Somalia', 'South Africa', 'South Georgia and the South Sandwich Islands', 'South Korea',
  'Korea', 'Republic of Korea', 'South Sudan',
  'Spain', 'Sri Lanka', 'Sudan', 'Suriname', 'Svalbard and Jan Mayen', 'Sweden',
  'Switzerland', 'Syria',
  'Taiwan', 'Tajikistan', 'Tanzania', 'Thailand', 'Timor-Leste', 'East Timor', 'Togo',
  'Tokelau', 'Tonga', 'Trinidad and Tobago', 'Tunisia', 'Turkey', 'Türkiye', 'Turkmenistan',
  'Turks and Caicos Islands', 'Tuvalu',
  'Uganda', 'Ukraine', 'United Arab Emirates', 'UAE', 'United Kingdom', 'UK', 'Great Britain',
  'Britain', 'England', 'Scotland', 'Wales', 'Northern Ireland', 'United States',
  'United States of America', 'USA', 'US', 'America', 'United States Virgin Islands',
  'U.S. Virgin Islands', 'US Virgin Islands', 'Virgin Islands (U.S.)',
  'United States Minor Outlying Islands', 'Uruguay', 'Uzbekistan',
  'Vanuatu', 'Vatican', 'Vatican City', 'Holy See', 'Venezuela', 'Vietnam', 'Viet Nam',
  'Wallis and Futuna', 'Western Sahara',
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
