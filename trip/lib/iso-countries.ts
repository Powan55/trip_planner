// The country vocabulary — every ISO 3166-1 officially-assigned entry, as ONE flat list of
// display names (issue #4).
//
// WHY A BUNDLED LIST AND NOT A LOOKUP: a country picker is a closed set of 249 short strings.
// Any service call for it would be a network dependency on data that never changes, on an app
// whose normal condition is foreign mobile data (D-088's free-tier rule would allow one, the
// offline story is what rules it out). Cities are the opposite case and stay free text — a city
// dataset is megabytes for a list nobody can enumerate anyway.
//
// WHY ISO 3166-1 IS THE MEMBERSHIP RULE: "which places count as a country" is a question with no
// neutral answer, and this app has no business inventing one. Deferring to the standard means the
// list is not a set of political judgements made in a travel app — Taiwan, Palestine, Kosovo
// (not assigned, therefore absent), Western Sahara and the rest are in or out because ISO says so.
// If someone disagrees with an entry, the disagreement is with ISO 3166-1, which is the point.
//
// WHERE THE LABELS DEVIATE, AND WHY: membership is ISO's, the WORDING is the common English short
// form wherever ISO's official name is a parenthetical construction — "South Korea", not "Korea
// (the Republic of)"; likewise Bolivia, Iran, Micronesia, Moldova, North Korea, Palestine, Russia,
// Syria, Taiwan, Tanzania, Venezuela, Vietnam, the two Congos, the two sets of Virgin Islands,
// Laos, Brunei and Turkey→Türkiye (ISO's own 2022 rename, kept). The stored string IS the string a
// stamp or a total renders, so a name nobody would say out loud is a defect in the feature, not a
// fidelity win. Everything else is ISO's short name verbatim, accents included.
//
// CODES ARE A WAY IN, NOT THE IDENTITY. The place search answers with alpha-2 codes, so a code can
// be turned into one of these names. `core/places/visited.ts` still stores and compares the display
// string, by design ("the CALLER owns the vocabulary").
//
// THE ORDER IS THE DISPLAY ORDER — authored, not sorted. Do NOT call `.sort()` on this: a
// code-unit sort exiles every accented name (Åland, Côte d'Ivoire, Curaçao, Réunion, Türkiye) to
// the end of the list, which is exactly where a user will not look for them.

import { foldPlaceName } from '@/core/places/visited';

/** Every ISO 3166-1 officially-assigned country/territory, alphabetical by display name. */
export const ISO_COUNTRIES: readonly string[] = [
  'Afghanistan',
  'Åland Islands',
  'Albania',
  'Algeria',
  'American Samoa',
  'Andorra',
  'Angola',
  'Anguilla',
  'Antarctica',
  'Antigua and Barbuda',
  'Argentina',
  'Armenia',
  'Aruba',
  'Australia',
  'Austria',
  'Azerbaijan',
  'Bahamas',
  'Bahrain',
  'Bangladesh',
  'Barbados',
  'Belarus',
  'Belgium',
  'Belize',
  'Benin',
  'Bermuda',
  'Bhutan',
  'Bolivia',
  'Bonaire, Sint Eustatius and Saba',
  'Bosnia and Herzegovina',
  'Botswana',
  'Bouvet Island',
  'Brazil',
  'British Indian Ocean Territory',
  'British Virgin Islands',
  'Brunei',
  'Bulgaria',
  'Burkina Faso',
  'Burundi',
  'Cabo Verde',
  'Cambodia',
  'Cameroon',
  'Canada',
  'Cayman Islands',
  'Central African Republic',
  'Chad',
  'Chile',
  'China',
  'Christmas Island',
  'Cocos (Keeling) Islands',
  'Colombia',
  'Comoros',
  'Cook Islands',
  'Costa Rica',
  "Côte d'Ivoire",
  'Croatia',
  'Cuba',
  'Curaçao',
  'Cyprus',
  'Czechia',
  'Democratic Republic of the Congo',
  'Denmark',
  'Djibouti',
  'Dominica',
  'Dominican Republic',
  'Ecuador',
  'Egypt',
  'El Salvador',
  'Equatorial Guinea',
  'Eritrea',
  'Estonia',
  'Eswatini',
  'Ethiopia',
  'Falkland Islands',
  'Faroe Islands',
  'Fiji',
  'Finland',
  'France',
  'French Guiana',
  'French Polynesia',
  'French Southern Territories',
  'Gabon',
  'Gambia',
  'Georgia',
  'Germany',
  'Ghana',
  'Gibraltar',
  'Greece',
  'Greenland',
  'Grenada',
  'Guadeloupe',
  'Guam',
  'Guatemala',
  'Guernsey',
  'Guinea',
  'Guinea-Bissau',
  'Guyana',
  'Haiti',
  'Heard Island and McDonald Islands',
  'Honduras',
  'Hong Kong',
  'Hungary',
  'Iceland',
  'India',
  'Indonesia',
  'Iran',
  'Iraq',
  'Ireland',
  'Isle of Man',
  'Israel',
  'Italy',
  'Jamaica',
  'Japan',
  'Jersey',
  'Jordan',
  'Kazakhstan',
  'Kenya',
  'Kiribati',
  'Kuwait',
  'Kyrgyzstan',
  'Laos',
  'Latvia',
  'Lebanon',
  'Lesotho',
  'Liberia',
  'Libya',
  'Liechtenstein',
  'Lithuania',
  'Luxembourg',
  'Macao',
  'Madagascar',
  'Malawi',
  'Malaysia',
  'Maldives',
  'Mali',
  'Malta',
  'Marshall Islands',
  'Martinique',
  'Mauritania',
  'Mauritius',
  'Mayotte',
  'Mexico',
  'Micronesia',
  'Moldova',
  'Monaco',
  'Mongolia',
  'Montenegro',
  'Montserrat',
  'Morocco',
  'Mozambique',
  'Myanmar',
  'Namibia',
  'Nauru',
  'Nepal',
  'Netherlands',
  'New Caledonia',
  'New Zealand',
  'Nicaragua',
  'Niger',
  'Nigeria',
  'Niue',
  'Norfolk Island',
  'North Korea',
  'North Macedonia',
  'Northern Mariana Islands',
  'Norway',
  'Oman',
  'Pakistan',
  'Palau',
  'Palestine',
  'Panama',
  'Papua New Guinea',
  'Paraguay',
  'Peru',
  'Philippines',
  'Pitcairn',
  'Poland',
  'Portugal',
  'Puerto Rico',
  'Qatar',
  'Republic of the Congo',
  'Réunion',
  'Romania',
  'Russia',
  'Rwanda',
  'Saint Barthélemy',
  'Saint Helena, Ascension and Tristan da Cunha',
  'Saint Kitts and Nevis',
  'Saint Lucia',
  'Saint Martin (French part)',
  'Saint Pierre and Miquelon',
  'Saint Vincent and the Grenadines',
  'Samoa',
  'San Marino',
  'Sao Tome and Principe',
  'Saudi Arabia',
  'Senegal',
  'Serbia',
  'Seychelles',
  'Sierra Leone',
  'Singapore',
  'Sint Maarten (Dutch part)',
  'Slovakia',
  'Slovenia',
  'Solomon Islands',
  'Somalia',
  'South Africa',
  'South Georgia and the South Sandwich Islands',
  'South Korea',
  'South Sudan',
  'Spain',
  'Sri Lanka',
  'Sudan',
  'Suriname',
  'Svalbard and Jan Mayen',
  'Sweden',
  'Switzerland',
  'Syria',
  'Taiwan',
  'Tajikistan',
  'Tanzania',
  'Thailand',
  'Timor-Leste',
  'Togo',
  'Tokelau',
  'Tonga',
  'Trinidad and Tobago',
  'Tunisia',
  'Türkiye',
  'Turkmenistan',
  'Turks and Caicos Islands',
  'Tuvalu',
  'Uganda',
  'Ukraine',
  'United Arab Emirates',
  'United Kingdom',
  'United States',
  'United States Minor Outlying Islands',
  'United States Virgin Islands',
  'Uruguay',
  'Uzbekistan',
  'Vanuatu',
  'Vatican City',
  'Venezuela',
  'Vietnam',
  'Wallis and Futuna',
  'Western Sahara',
  'Yemen',
  'Zambia',
  'Zimbabwe',
];

/** Alpha-2 codes in the order of `ISO_COUNTRIES`, one line per initial letter. */
export const ISO_COUNTRY_CODES: readonly string[] = `
  AF AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ
  BS BH BD BB BY BE BZ BJ BM BT BO BQ BA BW BV BR IO VG BN BG BF BI
  CV KH CM CA KY CF TD CL CN CX CC CO KM CK CR CI HR CU CW CY CZ
  CD DK DJ DM DO
  EC EG SV GQ ER EE SZ ET
  FK FO FJ FI FR GF PF TF
  GA GM GE DE GH GI GR GL GD GP GU GT GG GN GW GY
  HT HM HN HK HU
  IS IN ID IR IQ IE IM IL IT
  JM JP JE JO
  KZ KE KI KW KG
  LA LV LB LS LR LY LI LT LU
  MO MG MW MY MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ MM
  NA NR NP NL NC NZ NI NE NG NU NF KP MK MP NO
  OM
  PK PW PS PA PG PY PE PH PN PL PT PR
  QA
  CG RE RO RU RW
  BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS KR SS ES LK SD SR SJ SE CH SY
  TW TJ TZ TH TL TG TK TO TT TN TR TM TC TV
  UG UA AE GB US UM VI UY UZ
  VU VA VE VN
  WF EH
  YE
  ZM ZW
`
  .trim()
  .split(/\s+/);

/** Our name for an alpha-2 code, or undefined for one outside ISO 3166 (XK). */
export function countryName(code: string): string | undefined {
  return ISO_COUNTRIES[ISO_COUNTRY_CODES.indexOf(code)];
}

/**
 * Other names people type, by code. Not Korea, Congo or America: each can mean two places.
 * The place search knows some countries by one of these only, "Republic of Turkey" among them.
 */
const OTHER_NAMES: Record<string, string[]> = {
  AE: ['UAE'],
  CI: ['Ivory Coast'],
  CV: ['Cape Verde'],
  CZ: ['Czech Republic'],
  GB: ['UK', 'Great Britain', 'Britain', 'England', 'Scotland', 'Wales', 'Northern Ireland'],
  MO: ['Macau'],
  NL: ['The Netherlands', 'Holland'],
  TR: ['Republic of Turkey', 'Turkey'],
  US: ['USA', 'US', 'United States of America'],
};

/** Our name for a code first, then the others. */
export const countryNames = (code: string): string[] =>
  [countryName(code), ...(OTHER_NAMES[code] ?? [])].flatMap((name) => name ?? []);

/** The code of a country typed by any of its names, whatever the case. */
export function countryCodeOf(name: string): string | undefined {
  const typed = foldPlaceName(name);
  return ISO_COUNTRY_CODES.find((code) => countryNames(code).some((n) => foldPlaceName(n) === typed));
}
