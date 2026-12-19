/* Waymark map style.
   A vector map drawn for this app: quiet paper-and-ink land so the route is the loudest thing on it, with the
   paths and tracks runners and riders use shown clearly. Light and dark are two palettes over one set of layers.
   Data: OpenStreetMap, as OpenMapTiles vector tiles served by OpenFreeMap. */
(() => {
  'use strict';

  const PALETTE = {
    light: {
      land: '#F2F0EA', wood: '#CFE0C3', grass: '#DCE8D1', park: '#D7E6CC', pitch: '#C9DFBD', sand: '#EDE5CD',
      water: '#C2D9E6', building: '#E6E2DA', buildingEdge: '#D8D3C9', pedestrian: '#ECE8E0',
      roadEdge: '#D6D1C6', road: '#FFFFFF', roadMajor: '#FFFFFF', motorway: '#FBE6BF', motorwayEdge: '#E3C894',
      path: '#9C8E78', rail: '#BDB8AF', boundary: '#B4ADC0',
      label: '#3B3935', labelSoft: '#6C675E', labelRoad: '#6F695F', labelWater: '#557F95', labelPark: '#557549', halo: '#F2F0EA',
      under: '#111113', underEdge: '#FFFFFF',
    },
    dark: {
      land: '#15161A', wood: '#19291E', grass: '#1A2820', park: '#1B2B21', pitch: '#213526', sand: '#24221C',
      water: '#0B2430', building: '#1D1F23', buildingEdge: '#272A2F', pedestrian: '#1C1D21',
      roadEdge: '#101114', road: '#2B2E34', roadMajor: '#3A3E46', motorway: '#4B4333', motorwayEdge: '#2A2620',
      path: '#7E828B', rail: '#383A40', boundary: '#4C4864',
      label: '#D8D9DD', labelSoft: '#9FA2A9', labelRoad: '#9A9DA5', labelWater: '#5E94AD', labelPark: '#6F9D6B', halo: '#15161A',
      under: '#FFFFFF', underEdge: '#000000',
    },
  };

  const NAME = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
  const widthBy = (...stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
  const tunnelFade = ['case', ['==', ['get', 'brunnel'], 'tunnel'], 0.45, 1];
  const isLine = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
  const classIn = (...names) => ['match', ['get', 'class'], names, true, false];

  /** Road layers come as a pair: an edge underneath, then the surface. */
  function road(id, names, minzoom, width, fill, edge) {
    const base = { type: 'line', source: 'map', 'source-layer': 'transportation', minzoom, filter: ['all', isLine, classIn(...names)], layout: { 'line-cap': 'round', 'line-join': 'round' } };
    return [
      { ...base, id: `${id}-edge`, paint: { 'line-color': edge, 'line-opacity': tunnelFade, 'line-width': widthBy(...width.map((v, i) => i % 2 ? v + 1.6 : v)) } },
      { ...base, id, paint: { 'line-color': fill, 'line-opacity': tunnelFade, 'line-width': widthBy(...width) } },
    ];
  }
  const label = (id, sourceLayer, extra) => ({
    id, type: 'symbol', source: 'map', 'source-layer': sourceLayer, ...extra,
    layout: { 'text-field': NAME, 'text-font': ['Noto Sans Regular'], 'text-max-width': 8, ...extra.layout },
  });

  const STREET_FURNITURE = ['bus', 'bicycle_rental', 'bicycle_parking', 'drinking_water', 'toilets', 'information', 'atm', 'post', 'recycling', 'bench'];
  const EVERYDAY = ['shop', 'grocery', 'clothing_store', 'bar', 'beer', 'fast_food', 'cafe', 'restaurant', 'bakery', 'alcohol_shop', 'laundry', 'hairdresser', 'ice_cream', 'butcher', 'bank', 'office', 'lodging', 'car', 'fuel', 'parking'];
  /** Landmark dots and names in three bands, each letting in less important places as you zoom in. */
  function landmarks(p, text) {
    const notable = ['!', ['match', ['get', 'class'], [...EVERYDAY, ...STREET_FURNITURE], true, false]];
    const band = (id, minzoom, maxzoom, filter, strong, source = 'map') => {
      const base = { source, 'source-layer': 'poi', minzoom, ...(maxzoom ? { maxzoom } : {}), filter: ['all', ['has', 'name'], filter] };
      // The dot is part of the label (a bullet on its own line), so a place never shows a dot without its name.
      return [
        { ...base, id: `landmark-${id}`, type: 'symbol',
          layout: { 'text-field': ['format', '\u2022', { 'font-scale': 1.5 }, '\n', {}, NAME, {}], 'text-font': [strong ? 'Noto Sans Bold' : 'Noto Sans Regular'], 'text-size': strong ? 11.5 : 11, 'text-line-height': 1, 'text-anchor': 'top', 'text-offset': [0, -0.75], 'text-max-width': 7, 'text-padding': 4, 'symbol-sort-key': ['get', 'rank'] },
          paint: text(strong ? p.label : p.labelSoft) },
      ];
    };
    return [
      // Below zoom 14 the map data carries stations and little else, so that is all this band can show.
      ...band('far', 12, 14, ['all', notable, ['<=', ['get', 'rank'], 10]], true),
      ...band('mid', 14, 15, ['all', notable, ['<=', ['get', 'rank'], 12]], true),
      ...band('near', 15, 16, ['all', notable, ['<=', ['get', 'rank'], 30]], true),
      ...band('close', 16, null, ['<=', ['get', 'rank'], 80], false),
    ];
  }

  /** The app's own drawings (routes, dots, your position), kept in the style so they survive a theme change. */
  function overlays(p, data) {
    const out = { sources: {}, layers: [] };
    for (const g of ['history', 'plan', 'run', 'wait']) {
      out.sources[`${g}-lines`] = { type: 'geojson', lineMetrics: true, data: data[`${g}-lines`] || { type: 'FeatureCollection', features: [] } };
      out.sources[`${g}-dots`] = { type: 'geojson', data: data[`${g}-dots`] || { type: 'FeatureCollection', features: [] } };
      const line = (id, filter, paint) => ({ id: `${g}-${id}`, type: 'line', source: `${g}-lines`, filter, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint });
      const kind = k => ['==', ['get', 'kind'], k];
      out.layers.push(
        line('under-edge', kind('under'), { 'line-color': p.underEdge, 'line-width': 9 }),
        line('under', kind('under'), { 'line-color': p.under, 'line-width': 4 }),
        line('dash', kind('dash'), { 'line-color': p.under, 'line-width': 3, 'line-opacity': 0.75, 'line-dasharray': [0.4, 2.4] }),
        line('edge', kind('route'), { 'line-color': '#0D0D0F', 'line-width': 11 }),
        // your line runs from gold at the start to orange at the head, like the finish poster
        line('route', kind('route'), { 'line-width': 6, 'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#F5B301', 1, '#FF4A1C'] }),
        {
          id: `${g}-dots`, type: 'circle', source: `${g}-dots`,
          paint: { 'circle-radius': ['get', 'r'], 'circle-color': ['get', 'c'], 'circle-stroke-color': ['get', 's'], 'circle-stroke-width': ['get', 'sw'] },
        },
      );
    }
    out.sources.me = { type: 'geojson', data: data.me || { type: 'FeatureCollection', features: [] } };
    out.layers.push({ id: 'me-accuracy', type: 'circle', source: 'me', paint: { 'circle-color': '#0A7AFF', 'circle-opacity': 0.14, 'circle-radius': 0, 'circle-pitch-alignment': 'map' } });
    return out;
  }

  /**
   * The full style. `dark` picks the palette; `data` is the current contents of the app's own sources,
   * so that switching theme redraws the map without the route blinking out.
   */
  window.waymarkStyle = (dark, data = {}) => {
    const p = PALETTE[dark ? 'dark' : 'light'], over = overlays(p, data);
    const fill = (id, sourceLayer, color, extra = {}) => ({ id, type: 'fill', source: 'map', 'source-layer': sourceLayer, paint: { 'fill-color': color, ...extra.paint }, ...(extra.filter ? { filter: extra.filter } : {}), ...(extra.minzoom ? { minzoom: extra.minzoom } : {}) });
    const text = (color, size, more = {}) => ({ 'text-color': color, 'text-halo-color': p.halo, 'text-halo-width': 1.4, ...more });
    return {
      version: 8,
      name: `Waymark ${dark ? 'dark' : 'light'}`,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
            sources: { map: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' }, ...over.sources },
      layers: [
        { id: 'land', type: 'background', paint: { 'background-color': p.land } },
        fill('sand', 'landcover', p.sand, { filter: classIn('sand') }),
        fill('grass', 'landcover', p.grass, { filter: classIn('grass', 'farmland') }),
        fill('wood', 'landcover', p.wood, { filter: classIn('wood') }),
        fill('park', 'park', p.park, { filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false] }),
        fill('green-use', 'landuse', p.park, { filter: classIn('cemetery', 'garden') }),
        fill('pitch', 'landuse', p.pitch, { filter: classIn('pitch', 'track', 'stadium', 'playground') }),
        fill('water', 'water', p.water, { filter: ['!=', ['get', 'brunnel'], 'tunnel'] }),
        { id: 'waterway', type: 'line', source: 'map', 'source-layer': 'waterway', filter: ['!=', ['get', 'brunnel'], 'tunnel'], layout: { 'line-cap': 'round' }, paint: { 'line-color': p.water, 'line-width': widthBy(9, 0.6, 14, 2.2, 20, 12) } },
        fill('pedestrian-area', 'transportation', p.pedestrian, { minzoom: 14, filter: ['all', ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false], classIn('path', 'pedestrian')] }),
        { ...fill('building', 'building', p.building, { minzoom: 14 }), paint: { 'fill-color': p.building, 'fill-outline-color': p.buildingEdge, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, 1] } },

        { id: 'rail', type: 'line', source: 'map', 'source-layer': 'transportation', minzoom: 11, filter: ['all', isLine, classIn('rail', 'transit')], paint: { 'line-color': p.rail, 'line-opacity': tunnelFade, 'line-width': widthBy(11, 0.6, 16, 1.6, 20, 4), 'line-dasharray': [4, 2] } },
        ...road('service', ['service'], 14, [14, 0.6, 16, 3, 20, 14], p.road, p.roadEdge),
        ...road('minor', ['minor'], 12.5, [12.5, 0.5, 14, 2.4, 16, 6, 20, 26], p.road, p.roadEdge),
        ...road('tertiary', ['tertiary', 'secondary'], 9.5, [9.5, 0.6, 13, 2.6, 16, 8, 20, 32], p.roadMajor, p.roadEdge),
        ...road('primary', ['primary', 'trunk'], 6.5, [6.5, 0.6, 12, 2.6, 16, 10, 20, 38], p.roadMajor, p.roadEdge),
        ...road('motorway', ['motorway'], 5, [5, 0.6, 12, 3, 16, 11, 20, 40], p.motorway, p.motorwayEdge),
        // paths and tracks: what this app is for, so they are drawn as clear dotted lines from further out than usual
        { id: 'track', type: 'line', source: 'map', 'source-layer': 'transportation', minzoom: 12.5, filter: ['all', isLine, classIn('track')], layout: { 'line-join': 'round' }, paint: { 'line-color': p.path, 'line-opacity': tunnelFade, 'line-width': widthBy(12.5, 0.6, 15, 1.4, 20, 6), 'line-dasharray': [3, 1.2] } },
        { id: 'path', type: 'line', source: 'map', 'source-layer': 'transportation', minzoom: 12.5, filter: ['all', isLine, classIn('path', 'pedestrian')], layout: { 'line-join': 'round' }, paint: { 'line-color': p.path, 'line-opacity': tunnelFade, 'line-width': widthBy(12.5, 0.6, 15, 1.4, 20, 6), 'line-dasharray': [1.2, 1] } },
        { id: 'boundary', type: 'line', source: 'map', 'source-layer': 'boundary', filter: ['all', ['<=', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': p.boundary, 'line-width': widthBy(2, 0.6, 10, 1.6), 'line-dasharray': [3, 2] } },

        ...over.layers.filter(l => l.type !== 'circle'),   // routes sit above roads and under the names

        label('label-path', 'transportation_name', { minzoom: 15.5, filter: classIn('path', 'track'), layout: { 'symbol-placement': 'line', 'text-size': 11, 'text-font': ['Noto Sans Italic'] }, paint: text(p.labelRoad, 11) }),
        label('label-road', 'transportation_name', { minzoom: 13.5, filter: classIn('minor', 'service', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'), layout: { 'symbol-placement': 'line', 'text-size': ['interpolate', ['linear'], ['zoom'], 13.5, 10.5, 18, 14], 'text-letter-spacing': 0.02 }, paint: text(p.labelRoad, 12) }),
        label('label-waterway', 'waterway', { minzoom: 13, filter: isLine, layout: { 'symbol-placement': 'line', 'text-size': 12, 'text-font': ['Noto Sans Italic'], 'text-letter-spacing': 0.15 }, paint: text(p.labelWater, 12) }),
        label('label-water', 'water_name', { minzoom: 9, layout: { 'text-size': ['interpolate', ['linear'], ['zoom'], 9, 11, 16, 14], 'text-font': ['Noto Sans Italic'], 'text-letter-spacing': 0.1, 'text-max-width': 6 }, paint: text(p.labelWater, 13) }),
        label('label-park', 'park', { minzoom: 10.5, filter: ['==', ['geometry-type'], 'Point'], layout: { 'text-size': ['interpolate', ['linear'], ['zoom'], 12, 11, 17, 14], 'text-font': ['Noto Sans Italic'], 'text-max-width': 7 }, paint: text(p.labelPark, 13) }),
        // Landmarks, the things you steer by. The most prominent appear first, as a dot with a name; everyday
        // shops and cafes only join in once you are close enough to be looking for them.
        ...landmarks(p, text),
        label('label-peak', 'mountain_peak', { minzoom: 10.5, filter: ['<=', ['get', 'rank'], 2], layout: { 'text-field': ['case', ['has', 'ele'], ['concat', NAME, '\n', ['to-string', ['get', 'ele']], ' m'], NAME], 'text-size': 11.5, 'text-anchor': 'top', 'text-offset': [0, 0.5], 'text-max-width': 7 }, paint: text(p.label, 11) }),
        label('label-area', 'place', { minzoom: 11, maxzoom: 16.5, filter: classIn('suburb', 'neighbourhood', 'quarter', 'hamlet', 'isolated_dwelling'), layout: { 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10.5, 15, 13], 'text-transform': 'uppercase', 'text-letter-spacing': 0.12, 'text-max-width': 7 }, paint: text(p.labelSoft, 12) }),
        label('label-village', 'place', { minzoom: 9, maxzoom: 15, filter: classIn('village'), layout: { 'text-size': ['interpolate', ['linear'], ['zoom'], 9, 11, 14, 15] }, paint: text(p.label, 13) }),
        label('label-town', 'place', { minzoom: 6, maxzoom: 14, filter: classIn('town'), layout: { 'text-size': ['interpolate', ['linear'], ['zoom'], 6, 11, 13, 17], 'text-font': ['Noto Sans Bold'] }, paint: text(p.label, 14) }),
        label('label-city', 'place', { minzoom: 3, maxzoom: 13, filter: classIn('city'), layout: { 'text-size': ['interpolate', ['linear'], ['zoom'], 3, 11, 8, 15, 12, 22], 'text-font': ['Noto Sans Bold'], 'symbol-sort-key': ['get', 'rank'] }, paint: text(p.label, 16) }),
        label('label-country', 'place', { maxzoom: 7, filter: classIn('country'), layout: { 'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10, 6, 16], 'text-font': ['Noto Sans Bold'], 'text-transform': 'uppercase', 'text-letter-spacing': 0.1, 'text-max-width': 6, 'symbol-sort-key': ['get', 'rank'] }, paint: text(p.labelSoft, 13) }),

        ...over.layers.filter(l => l.type === 'circle'),   // dots and your position go on top of everything
      ],
    };
  };
  window.waymarkStyle.sources = ['history', 'plan', 'run', 'wait'];
})();
