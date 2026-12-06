import * as THREE from 'three';
import * as topojson from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import countriesAtlas from 'world-atlas/countries-50m.json';
import { GLOBE_RADIUS, latLonToVec3 } from '../utils/geo';

function createEarthTexture(landGeo: GeoJSON.FeatureCollection | GeoJSON.GeometryObject): THREE.CanvasTexture {
  const width = 4096;
  const height = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Flat deep ocean fill (avoids 8-bit gradient banding on dark monitors)
  ctx.fillStyle = '#040a17';
  ctx.fillRect(0, 0, width, height);

  // Subtle lat/lon graticule
  ctx.strokeStyle = 'rgba(56, 114, 178, 0.09)';
  ctx.lineWidth = 1;
  for (let lon = -180; lon <= 180; lon += 15) {
    const x = ((lon + 180) / 360) * width;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = ((90 - lat) / 180) * height;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // Draw land polygons with continuous longitude unwrapping so rings crossing ±180°
  // (e.g., Chukotka/Eurasia, Wrangel Island, Fiji, Antarctica) never draw horizontal chords across the map.
  const drawRings = (rings: number[][][]) => {
    const normalRings: [number, number][][] = [];
    let minLon = Infinity;
    let maxLon = -Infinity;

    for (const ring of rings) {
      if (ring.length < 3) continue;

      const unwrapped: [number, number][] = [];
      let prevLon = ring[0][0];
      let rMin = prevLon;
      let rMax = prevLon;
      unwrapped.push([prevLon, ring[0][1]]);

      for (let i = 1; i < ring.length; i++) {
        let lon = ring[i][0];
        const lat = ring[i][1];
        while (lon - prevLon > 180) lon -= 360;
        while (lon - prevLon < -180) lon += 360;
        unwrapped.push([lon, lat]);
        if (lon < rMin) rMin = lon;
        if (lon > rMax) rMax = lon;
        prevLon = lon;
      }

      // Polar ring (Antarctica) wraps ~360° around the pole
      const endDelta = unwrapped[unwrapped.length - 1][0] - unwrapped[0][0];
      if (Math.abs(endDelta) > 180) {
        const poleY = unwrapped[0][1] < 0 ? height : 0;
        for (const shift of [-width, 0, width]) {
          ctx.beginPath();
          for (let i = 0; i < unwrapped.length; i++) {
            const x = ((unwrapped[i][0] + 180) / 360) * width + shift;
            const y = ((90 - unwrapped[i][1]) / 180) * height;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          const lastX = ((unwrapped[unwrapped.length - 1][0] + 180) / 360) * width + shift;
          const firstX = ((unwrapped[0][0] + 180) / 360) * width + shift;
          ctx.lineTo(lastX, poleY);
          ctx.lineTo(firstX, poleY);
          ctx.closePath();
          ctx.fill();
        }
        continue;
      }

      normalRings.push(unwrapped);
      if (rMin < minLon) minLon = rMin;
      if (rMax > maxLon) maxLon = rMax;
    }

    if (normalRings.length === 0) return;

    const shifts: number[] = [0];
    if (maxLon > 180) shifts.push(-width);
    if (minLon < -180) shifts.push(width);

    for (const shift of shifts) {
      ctx.beginPath();
      for (const unwrapped of normalRings) {
        for (let i = 0; i < unwrapped.length; i++) {
          const x = ((unwrapped[i][0] + 180) / 360) * width + shift;
          const y = ((90 - unwrapped[i][1]) / 180) * height;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
      }
      ctx.fill('evenodd');
    }
  };

  ctx.fillStyle = '#0e1b30';
  const drawGeometry = (geom: GeoJSON.Geometry) => {
    if (geom.type === 'Polygon') {
      drawRings(geom.coordinates);
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.coordinates) {
        drawRings(poly);
      }
    } else if (geom.type === 'GeometryCollection') {
      for (const g of geom.geometries) drawGeometry(g);
    }
  };

  if (landGeo.type === 'FeatureCollection') {
    for (const feat of landGeo.features) {
      if (feat.geometry) drawGeometry(feat.geometry);
    }
  } else {
    drawGeometry(landGeo as GeoJSON.Geometry);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

function buildLineSegmentsFromMultiLine(
  multiLine: GeoJSON.MultiLineString | GeoJSON.LineString,
  radius: number,
  color: number,
  opacity: number
): THREE.LineSegments {
  const lines =
    multiLine.type === 'LineString' ? [multiLine.coordinates] : multiLine.coordinates;

  let segCount = 0;
  for (const line of lines) {
    if (line.length > 1) segCount += line.length - 1;
  }

  const positions = new Float32Array(segCount * 6);
  const v = new THREE.Vector3();
  let ptr = 0;

  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      const [lon1, lat1] = line[i];
      const [lon2, lat2] = line[i + 1];
      // Skip antimeridian wrap artifacts
      if (Math.abs(lon2 - lon1) > 180) continue;

      latLonToVec3(lat1, lon1, radius, v);
      positions[ptr++] = v.x;
      positions[ptr++] = v.y;
      positions[ptr++] = v.z;

      latLonToVec3(lat2, lon2, radius, v);
      positions[ptr++] = v.x;
      positions[ptr++] = v.y;
      positions[ptr++] = v.z;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, ptr), 3));
  const material = new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
  });

  return new THREE.LineSegments(geometry, material);
}

export interface StylizedEarth {
  group: THREE.Group;
  setDetailFade: (tileOpacity: number) => void;
}

export function buildStylizedEarth(): StylizedEarth {
  const group = new THREE.Group();
  const topo = countriesAtlas as unknown as Topology<{
    countries: GeometryCollection;
    land: GeometryCollection;
  }>;

  const landGeo = topojson.feature(topo, topo.objects.land);
  const earthTex = createEarthTexture(landGeo);

  // Main globe sphere (dithering eliminates 8-bit dark gradient banding)
  const sphereGeo = new THREE.SphereGeometry(GLOBE_RADIUS, 96, 64);
  const sphereMat = new THREE.MeshPhongMaterial({
    map: earthTex,
    specular: new THREE.Color('#071428'),
    shininess: 4,
    emissive: new THREE.Color('#030812'),
    emissiveIntensity: 0.45,
    dithering: true,
  });
  const earthMesh = new THREE.Mesh(sphereGeo, sphereMat);
  group.add(earthMesh);

  // Crisp glowing coastlines (outer land boundary)
  const coastlineMesh = topojson.mesh(topo, topo.objects.land);
  const coastlines = buildLineSegmentsFromMultiLine(
    coastlineMesh,
    GLOBE_RADIUS + 0.015,
    0x3b82c4,
    0.55
  );
  group.add(coastlines);

  // Subtle internal country borders
  const borderMesh = topojson.mesh(topo, topo.objects.countries, (a, b) => a !== b);
  const borders = buildLineSegmentsFromMultiLine(
    borderMesh,
    GLOBE_RADIUS + 0.012,
    0x254d7a,
    0.32
  );
  group.add(borders);

  // Outer Fresnel atmosphere glow — thin, dark-cobalt horizon halo that fades smoothly into space
  const atmosGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.045, 96, 64);
  const atmosMat = new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewPos;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      varying vec3 vNormal;
      varying vec3 vViewPos;
      float dither(vec2 p) {
        return (fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
      }
      void main() {
        vec3 viewDir = normalize(vViewPos);
        // On a BackSide sphere, -dot(vNormal, viewDir) is 0.0 at the outer edge and increases inward
        float inward = clamp(-dot(vNormal, viewDir), 0.0, 1.0);
        float intensity = pow(inward, 3.8) * 0.42;
        vec3 glowColor = mix(vec3(0.03, 0.14, 0.38), vec3(0.10, 0.36, 0.72), inward);
        vec3 outCol = max(vec3(0.0), glowColor * intensity + dither(gl_FragCoord.xy));
        gl_FragColor = vec4(outCol, 1.0);
      }
    `,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  group.add(new THREE.Mesh(atmosGeo, atmosMat));

  // Subtle inner rim highlight on front face
  const rimGeo = new THREE.SphereGeometry(GLOBE_RADIUS + 0.006, 96, 64);
  const rimMat = new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewPos;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      varying vec3 vNormal;
      varying vec3 vViewPos;
      float dither(vec2 p) {
        return (fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
      }
      void main() {
        vec3 viewDir = normalize(vViewPos);
        float ndotv = max(0.0, dot(vNormal, viewDir));
        float fresnel = pow(1.0 - ndotv, 5.5) * 0.16;
        vec3 outCol = max(vec3(0.0), vec3(0.08, 0.30, 0.68) * fresnel + dither(gl_FragCoord.xy));
        gl_FragColor = vec4(outCol, 1.0);
      }
    `,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  group.add(new THREE.Mesh(rimGeo, rimMat));

  const coastMat = coastlines.material as THREE.LineBasicMaterial;
  const borderMat = borders.material as THREE.LineBasicMaterial;

  return {
    group,
    setDetailFade(tileOpacity: number) {
      const keep = Math.max(0, 1 - tileOpacity * 1.15);
      coastMat.opacity = 0.55 * keep;
      borderMat.opacity = 0.32 * keep;
      coastlines.visible = keep > 0.02;
      borders.visible = keep > 0.02;
    },
  };
}

export function buildStarfield(count: number = 2200): THREE.Points {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const r = 600 + Math.random() * 900;
    const u = Math.random();
    const v = Math.random();
    const theta = u * 2.0 * Math.PI;
    const phi = Math.acos(2.0 * v - 1.0);

    positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.cos(phi);
    positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

    const brightness = 0.35 + Math.random() * 0.65;
    const tint = Math.random();
    colors[i * 3] = brightness * (tint > 0.8 ? 0.85 : 0.95);
    colors[i * 3 + 1] = brightness * (tint > 0.8 ? 0.92 : 0.97);
    colors[i * 3 + 2] = brightness;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const material = new THREE.PointsMaterial({
    size: 1.6,
    vertexColors: true,
    transparent: true,
    opacity: 0.72,
    sizeAttenuation: true,
    depthWrite: false,
  });

  return new THREE.Points(geometry, material);
}
