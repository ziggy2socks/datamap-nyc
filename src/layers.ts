import { GRAY_LEGEND, RAMP_ACCENT, rampGray } from './ramp';
import type { Layer, LayerGroup } from './types';

export const LAND_USE_LABELS: Record<string, string> = {
  '01': 'One & Two Family',
  '02': 'Multi-Family Walkup',
  '03': 'Multi-Family Elevator',
  '04': 'Mixed Residential',
  '05': 'Commercial & Office',
  '06': 'Industrial',
  '07': 'Transportation',
  '08': 'Public Facilities',
  '09': 'Open Space',
  '10': 'Parking',
  '11': 'Vacant Land',
};

export const LAND_USE_COLORS: Record<string, string> = {
  // Standard NYC land-use palette (NYC Dept. of City Planning / ZoLa, PLUTO
  // LandUse codes): yellows→browns residential, red commercial, purple
  // industrial, blue institutional, green open space, greys parking/vacant.
  '01': '#FEFFA8', // One & Two Family — pale yellow
  '02': '#FCB842', // Multi-Family Walkup — yellow-orange
  '03': '#B16E00', // Multi-Family Elevator — brown
  '04': '#FF8341', // Mixed Residential & Commercial — orange
  '05': '#FC2929', // Commercial & Office — red
  '06': '#E362FB', // Industrial & Manufacturing — purple
  '07': '#E0BEEB', // Transportation & Utility — lavender
  '08': '#44A3D5', // Public Facilities & Institutions — blue
  '09': '#78D271', // Open Space & Recreation — green
  '10': '#BAB8B6', // Parking — light grey
  '11': '#555555', // Vacant Land — dark grey
};

// ── Layer definitions ────────────────────────────────────────

export const LAYER_GROUPS: LayerGroup[] = [
  {
    id: 'environment',
    label: 'Environment',
    layers: [
      {
        id: 'park_score',
        label: 'Park Access',
        description: 'Gravity score: cumulative access to open space within 1 mile, percentile-ranked across 849k parcels.',
        info: {
          what: 'How well-connected each parcel is to NYC\'s parks and open spaces, scored as a percentile rank from 0–100.',
          how: 'A gravity model sums up access to every open space within 1 mile, weighted by park acreage and penalized by distance. Larger, closer parks contribute more. Distance is measured to the nearest edge of each park polygon — not its center — so a parcel on the edge of Central Park scores the same as one inside it. The raw gravity value is then percentile-ranked: a score of 72 means this parcel has better park access than 72% of all NYC parcels.',
          formula: 'score = Σ (acres_i) / (dist_edge_i + 50)²',
          source: 'NYC Parks Dept. Open Space GIS (2024). Park polygon boundaries via NYC Open Data. Scored across 849,801 parcels from NYC MapPLUTO 24v2.',
          caveats: 'Open space parcels (parks themselves) are excluded from ranking and shown as transparent. Score reflects proximity to all open space types — passive parks, playgrounds, greenways, and plazas. Does not distinguish park quality, programming, or amenities.',
        },
        property: 'park_score',
        type: 'continuous',
        colorScale: GRAY_LEGEND,
        accentColor: RAMP_ACCENT,
        legendMin: 'Less access',
        legendMax: 'More access',
        enabled: false,
        opacity: 0.75,
      },
      {
        // TEST: park access in the arborregions similarity ramp (teal = top ~20%)
        id: 'park_score_arbor',
        label: 'Park Access (Arbor ramp, test)',
        description: 'Same data as Park Access, drawn in the arborregions colour ramp for comparison.',
        info: {
          what: 'Test layer: identical to Park Access, coloured with the arborregions similarity ramp instead of greyscale.',
          how: 'Same gravity-model percentile as Park Access. Low access is pale cream, rising through gold, orange, red and plum; the top ~20% of parcels (score 80+) jump to teal.',
          source: 'NYC Parks Dept. Open Space GIS (2024); NYC MapPLUTO.',
          caveats: 'Temporary comparison layer.',
        },
        property: 'park_score',
        type: 'continuous',
        colorScale: ['#f6f0de', '#f4d696', '#eea04a', '#d6562e', '#b0283c', '#762c78', '#34608c', '#1e8c88', '#0c6e68'],
        accentColor: '#1e8c88',
        legendMin: 'Less access',
        legendMax: 'More access',
        enabled: false,
        opacity: 0.85,
      },
      {
        id: 'canopy_pct',
        label: 'Tree Canopy',
        description: 'Share of land under tree canopy within ~100 m of the parcel (2021).',
        info: {
          what: 'How leafy the immediate surroundings are: the share of land covered by tree crowns in a 200 m × 200 m window centred on the parcel.',
          how: 'From the 2021 NYC land-cover map (6-inch resolution, derived from LiDAR and aerial imagery). Tree canopy is any crown taller than 8 ft, including street trees and backyard trees. Each parcel takes the canopy share of the surrounding window; the citywide median is about 19%.',
          formula: 'canopy % = canopy cells / land cells, 200 m window',
          source: 'NYC Land Cover 2021 (6 in), The Nature Conservancy New York Cities Program / University of Vermont Spatial Analysis Lab (zenodo.org/records/14053441).',
          caveats: 'Parks and open-space parcels are left blank and unranked — they are the canopy rather than places that benefit from it — but their trees do count toward neighbouring parcels. Measures canopy around the parcel, not on the lot alone. Water is excluded from the denominator. Overlays use the percentile rank of this value.',
        },
        property: 'canopy_pct' as keyof import('./types').ParcelProperties,
        type: 'continuous',
        colorScale: GRAY_LEGEND,
        accentColor: RAMP_ACCENT,
        legendMin: '0%',
        legendMax: '50%+',
        enabled: false,
        opacity: 0.8,
      },
      {
        id: 'open_space_polys',
        label: 'Open Space Boundaries',
        description: 'Park and open space polygon boundaries from NYC Parks Dept + state/regional parks (Gantry, Gateway, etc.).',
        info: {
          what: 'The actual polygon footprints of NYC parks, playgrounds, green spaces, and state/regional parks within the five boroughs.',
          how: 'Polygon boundaries for 2,058 NYC Parks-managed open spaces, plus 8 major state and regional parks (Gantry Plaza State Park, Gateway National Recreation Area, Jamaica Bay Wildlife Refuge, Shirley Chisholm State Park, and others) sourced from OpenStreetMap. Displayed as a semi-transparent green fill with boundary outline.',
          source: 'NYC Parks Dept. Open Space GIS (2024), NYC Open Data. State/regional parks: OpenStreetMap contributors (ODbL).',
          caveats: 'Does not include all state parks — only major ones within or adjacent to the five boroughs. Hudson River Park Trust and some smaller managed areas may be missing.',
        },
        property: 'park_score' as keyof import('./types').ParcelProperties,
        type: 'binary',
        colorScale: [rampGray(0), rampGray(1)],
        accentColor: RAMP_ACCENT,
        enabled: false,
        opacity: 0.7,
        isReference: true,
      },
      {
        id: 'flood_100yr',
        label: '100-Year Floodplain',
        description: 'FEMA 1% annual chance flood zone. Parcels inside face a 26% cumulative flood probability over a 30-year mortgage.',
        info: {
          what: 'Parcels that fall within FEMA\'s 100-year flood zone — areas with a 1% annual probability of flooding from coastal storm surge or riverine flooding.',
          how: 'Binary flag: 1 = parcel centroid lies within the FEMA Special Flood Hazard Area (SFHA), Zone AE or VE. A "1% annual chance" flood means there is a 26% cumulative probability of at least one flood event over a 30-year period — the typical length of a mortgage.',
          source: 'FEMA National Flood Hazard Layer (NFHL), effective 2020. NYC counties: New York (36061), Kings (36047), Queens (36081), Bronx (36005), Richmond (36085). Accessed via NYC DEP / NYC Open Data.',
          caveats: 'FEMA maps are updated periodically and may not reflect recent shoreline changes or current storm surge models. NYC\'s own climate projections (e.g., NYC Panel on Climate Change) suggest substantially larger future flood zones by 2050–2100. Does not include Sandy-era inundation extent.',
        },
        property: 'flood_100yr',
        type: 'binary',
        colorScale: [rampGray(0), rampGray(1)],
        accentColor: RAMP_ACCENT,
        enabled: false,
        opacity: 0.75,
      },
      {
        id: 'flood_storm',
        label: 'Stormwater Flood Risk',
        description: 'NYC DEP moderate stormwater flood risk — areas that flood during heavy rain events (~2 in/hr), distinct from coastal surge.',
        info: {
          what: 'Areas at risk of street and property flooding during intense rainfall events, independent of coastal storm surge or sea level rise.',
          how: 'Binary flag: 1 = parcel centroid falls within the NYC DEP "moderate" stormwater flood risk area. These are low-lying areas that collect runoff when the sewer system is overwhelmed during heavy rain (~2 inches/hour or more). This is street flooding, not coastal inundation.',
          source: 'NYC DEP Stormwater Flood Maps (2022), published via NYC Open Data. Modeled at current sea level. Separate from FEMA coastal flood zones.',
          caveats: 'Moderate risk is the middle tier (three tiers: moderate, high, nuisance). Does not reflect future climate scenarios. Many red-lined areas on this map overlap with low-income neighborhoods — this is a known environmental justice issue in NYC.',
        },
        property: 'flood_storm',
        type: 'binary',
        colorScale: [rampGray(0), rampGray(1)],
        accentColor: RAMP_ACCENT,
        enabled: false,
        opacity: 0.75,
      },
    ],
  },
  {
    id: 'access',
    label: 'Access',
    layers: [
      {
        id: 'commute',
        label: 'Commute Time',
        description: 'Typical subway + walking time from every parcel to a destination you choose.',
        info: {
          what: 'Pick a destination (work, school, family) and every parcel is shaded by how long it typically takes to get there by subway and on foot.',
          how: 'Each trip is three legs. 1) Walk from the parcel to one of its three nearest stations, measured on the OpenStreetMap street network. 2) Ride from station to station: the median weekday time for departures between 7 and 9am, every 5 minutes, so it includes the usual wait and any transfers (MTA schedules). 3) Walk from the arrival station to your destination. The fastest combination wins, or walking the whole way if that is quicker. The result is a stable "typical" time, not a single departure.',
          formula: 'time = min over stations (walk₁ + subway median + walk₂)',
          source: 'MTA NYCT subway GTFS (weekday schedule); OpenStreetMap pedestrian network; Staten Island Ferry modelled as a 37-minute link.',
          caveats: 'Subway and walking only — buses, Citi Bike, LIRR/Metro-North, PATH and driving are not included yet, so areas that depend on buses (much of eastern Queens, Staten Island, south Brooklyn) will read slower than reality. The last walk to your destination is estimated as straight-line distance × 1.3. Weekday morning schedule.',
        },
        property: 'commute' as keyof import('./types').ParcelProperties,
        type: 'continuous',
        colorScale: GRAY_LEGEND.slice().reverse(),
        accentColor: RAMP_ACCENT,
        legendMin: '10 min',
        legendMax: '90+ min',
        enabled: false,
        opacity: 0.85,
      },
      {
        id: 'transit_pct',
        label: 'Transit Access',
        description: 'How much subway service is within a short walk (weekday AM peak).',
        info: {
          what: 'How much subway service a parcel can reach on foot: frequent trains a few minutes away score high, infrequent or distant stations score low.',
          how: 'For each of the parcel\'s three nearest stations (walking distance on the street network), count weekday 7–10am trains per hour, discounted by the walk time, and add them up. The total is percentile-ranked across all NYC parcels.',
          formula: 'score = Σ trains/hr × e^(−walk min / 5), ranked',
          source: 'MTA NYCT subway GTFS; OpenStreetMap pedestrian network.',
          caveats: 'Subway only — buses, ferries, LIRR, Metro-North and PATH are not counted yet. Frequency, not destinations: a frequent local line counts the same as a frequent express.',
        },
        property: 'transit_pct' as keyof import('./types').ParcelProperties,
        type: 'continuous',
        colorScale: GRAY_LEGEND,
        accentColor: RAMP_ACCENT,
        legendMin: 'Less',
        legendMax: 'More',
        enabled: false,
        opacity: 0.8,
      },
      {
        id: 'walk_pct',
        label: 'Walkability',
        description: 'Everyday destinations, street connectivity and transit within a 10-minute walk.',
        info: {
          what: 'How much of daily life is within a 10-minute walk, and how easy the street grid makes it to get there.',
          how: 'Three equal parts, each percentile-ranked: (1) shops, restaurants, services, schools, parks and other destinations within 800 m along the street network, weighted closer = more; (2) street intersections within 800 m, a measure of grid connectivity; (3) Transit Access. The average is ranked again across all parcels.',
          formula: 'walk = rank( ⅓ destinations + ⅓ intersections + ⅓ transit )',
          source: 'OpenStreetMap contributors (ODbL): pedestrian network and ~249k mapped destinations; MTA GTFS.',
          caveats: 'Destination counts depend on how thoroughly an area is mapped in OpenStreetMap. Does not judge sidewalk quality, safety, or topography. An open, inspectable alternative to proprietary walk scores, not a copy of one.',
        },
        property: 'walk_pct' as keyof import('./types').ParcelProperties,
        type: 'continuous',
        colorScale: GRAY_LEGEND,
        accentColor: RAMP_ACCENT,
        legendMin: 'Car-dependent',
        legendMax: 'Walkable',
        enabled: false,
        opacity: 0.8,
      },
    ],
  },
  {
    id: 'built',
    label: 'Built Environment',
    layers: [
      {
        id: 'numfloors',
        label: 'Building Height',
        description: 'Floors above grade per MapPLUTO. Reveals NYC\'s density gradient from Manhattan towers to outer-borough rowhouses.',
        info: {
          what: 'The number of above-grade floors in the building on each parcel, as reported by NYC Department of City Planning.',
          how: 'Raw floor count from MapPLUTO. Parcels with no building (vacant land, parking, open space) show 0 floors. The color ramp runs from neutral gray (0–1 floors) to deep slate blue (60+ floors). NYC\'s tallest building is 111 West 57th St at 93 floors (432 Park Avenue records 104 but MapPLUTO uses a different methodology).',
          source: 'NYC MapPLUTO 24v2, NYC Department of City Planning. Released under CC BY 4.0. Updated annually.',
          caveats: 'Floor counts in MapPLUTO can lag real construction by 1–3 years. Converted industrial buildings and lofts may show inaccurate floor counts. Does not capture mezzanines, mechanical floors, or below-grade levels.',
        },
        property: 'numfloors',
        type: 'continuous',
        colorScale: GRAY_LEGEND,
        accentColor: RAMP_ACCENT,
        legendMin: 'Low-rise',
        legendMax: 'Tower',
        enabled: false,
        opacity: 0.75,
      },
      {
        id: 'yearbuilt',
        label: 'Year Built',
        description: 'Year of original construction. Darker = older. Reveals NYC\'s building eras from tenement blocks to contemporary towers.',
        info: {
          what: 'The year the primary building on each parcel was originally constructed, as recorded in NYC property records.',
          how: 'Raw year from MapPLUTO. Color runs from dark brown (pre-1900) to neutral warm gray (post-2000). NYC\'s building stock layers visibly by era: pre-1900 tenement blocks in Lower East Side and Harlem; 1900–1940 pre-war elevator buildings along transit corridors; 1940–1970 postwar public housing and suburban expansion; 1970–2000 relative stagnation; 2000+ luxury and mixed-use in redeveloped areas.',
          source: 'NYC MapPLUTO 24v2, NYC Department of City Planning. Year built from Department of Finance property records.',
          caveats: 'Gut-renovated buildings may still reflect original construction year. Parcels with multiple buildings show the year of the primary structure. Year = 0 means no year on record — shown as neutral. Historic preservation and landmark status are not reflected here.',
        },
        property: 'yearbuilt',
        type: 'continuous',
        colorScale: GRAY_LEGEND,
        accentColor: RAMP_ACCENT,
        legendMin: 'Newer',
        legendMax: 'Older',
        enabled: false,
        opacity: 0.75,
      },
      {
        id: 'density',
        label: 'Residential Density',
        description: 'Residential units per 1,000 sq ft of lot area. High = dense apartment buildings; low = detached homes or non-residential uses.',
        info: {
          what: 'A measure of how densely residential each parcel is — the number of housing units packed into each 1,000 square feet of lot area.',
          how: 'Calculated as: (residential units × 1,000) ÷ lot area in sq ft. A single-family home on a 5,000 sf lot = 0.2 units/ksf. A 200-unit apartment on a 20,000 sf lot = 10 units/ksf. Zero means no residential units recorded (commercial, industrial, vacant, etc.).',
          formula: 'density = (unitsres × 1000) / lotarea',
          source: 'NYC MapPLUTO 24v2, NYC Department of City Planning. Unit counts from Department of Buildings records and Department of Finance.',
          caveats: 'Illegal or undocumented units are not reflected. Newly completed buildings may not yet have final unit counts. Very small lot areas can produce extreme outliers. Does not capture building occupancy or vacancy rates.',
        },
        property: 'density',
        type: 'continuous',
        colorScale: GRAY_LEGEND,
        accentColor: RAMP_ACCENT,
        legendMin: 'Sparse',
        legendMax: 'Dense',
        enabled: false,
        opacity: 0.75,
      },
    ],
  },
  {
    id: 'education',
    label: 'Education',
    layers: [
      {
        id: 'school_zones',
        label: 'Public Elementary School Zone',
        description: 'Each parcel shaded by the ELA proficiency of its zoned public elementary school; zone boundaries outlined.',
        info: {
          what: 'The public elementary school a parcel is zoned for, and how that school performs on state ELA (English Language Arts) assessments. Every parcel takes its zoned school\'s score, so the map reads lot by lot; thin lines mark the zone boundaries.',
          how: 'Each zone polygon represents the catchment area for a single NYC public school. Color reflects that school\'s average ELA proficiency score on a 1.0–4.0 scale from the NYC DOE School Quality Report: 1.0 = well below grade level, 2.0 = approaching, 3.0 = at grade level, 4.0 = above grade level. City average is ~2.9. Score is percentile-ranked against all NYC schools.',
          source: 'School zone polygons: NYC Open Data, NYC Dept. of Education, 2024–25 school year (datasets cmjf-yawu, t26j-jbq7, ruu9-egea). Quality scores: NYC DOE School Quality Reports 2024, NYC Open Data dataset dnpx-dfnc.',
          caveats: 'Elementary only: most NYC middle and high schools are admitted by choice or screen rather than address, so zones there are partial or symbolic. Parcels with no zoned school or no score are left grey. Scores reflect 2022–23 school year performance (most recent available as of 2024). ELA scores compare students to peer groups, not absolute benchmarks. Scores do not capture after-school programming, art, sports, or community.',
        },
        property: 'park_score' as keyof import('./types').ParcelProperties, // placeholder; school_zones layer uses its own GeoJSON source
        type: 'continuous',
        colorScale: GRAY_LEGEND,
        accentColor: RAMP_ACCENT,
        enabled: false,
        opacity: 0.65,
      },
    ],
  },
  {
    id: 'land',
    label: 'Land',
    layers: [
      {
        id: 'landuse',
        label: 'Land Use',
        description: 'NYC DCP land use classification — 11 categories from single-family residential to open space. Source: MapPLUTO 24v2.',
        info: {
          what: 'How each parcel is officially classified by NYC Department of City Planning — what the land is used for, not what the building looks like.',
          how: 'MapPLUTO assigns each parcel one of 11 land use categories based on the building class and use recorded in Department of Finance records. Categories reflect primary use; a building with retail on ground floor and apartments above is classified by its dominant use.',
          source: 'NYC MapPLUTO 24v2, NYC Department of City Planning. Released under CC BY 4.0. LandUse codes documented at: nyc.gov/site/planning/data-maps/open-data/pluto-data-dictionary.page',
          caveats: 'Land use reflects official records, not always current reality. Vacant land (11) includes long-undeveloped lots awaiting redevelopment. Public facilities (08) includes schools, hospitals, government buildings, and houses of worship. Mixed-use buildings are classified by primary use only.',
        },
        property: 'landuse',
        type: 'categorical',
        colorScale: Object.values(LAND_USE_COLORS),
        accentColor: RAMP_ACCENT,
        categories: LAND_USE_LABELS,
        enabled: false,
        opacity: 0.75,
      },
    ],
  },
];

// Flat list for backwards compatibility
export const LAYERS: Layer[] = LAYER_GROUPS.flatMap(g => g.layers);
