import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { findIndexAtTime, TimelineDataset } from '../data/timelineData';
import { GLOBE_RADIUS, latLonToVec3 } from '../utils/geo';
import { buildStarfield, buildStylizedEarth } from './earthBuilder';
import { FlightArcLayer } from './flightLayer';
import { SphericalHeatmapLayer } from './heatmapLayer';
import { MapTileOverlay } from './mapTileLayer';
import { TravelPathLayer } from './pathLayer';

export type LayerMode = 'auto' | 'both' | 'lines' | 'heatmap';
export type ColorMode = 'recency' | 'mode';

export interface GlobeSettings {
  rangeStartTs: number;
  rangeEndTs: number;
  trailWindowSec: number; // 0 = all in range
  layerMode: LayerMode;
  colorMode: ColorMode;
  heatmapIntensity: number; // 0..1
  showFlights: boolean;
  showDetailMap: boolean;
  followCamera: boolean;
}

interface GlobeCanvasProps {
  dataset: TimelineDataset;
  currentTsRef: React.MutableRefObject<number>;
  isPlayingRef: React.MutableRefObject<boolean>;
  speedRef: React.MutableRefObject<number>;
  loopRef: React.MutableRefObject<boolean>;
  settings: GlobeSettings;
  onTimeTick: (ts: number, pointIdx: number, isPlaying: boolean) => void;
  resetCameraSignal: number;
}

export const GlobeCanvas: React.FC<GlobeCanvasProps> = ({
  dataset,
  currentTsRef,
  isPlayingRef,
  speedRef,
  loopRef,
  settings,
  onTimeTick,
  resetCameraSignal,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<GlobeSettings>(settings);
  settingsRef.current = settings;

  const onTimeTickRef = useRef(onTimeTick);
  onTimeTickRef.current = onTimeTick;

  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const heatmapRef = useRef<SphericalHeatmapLayer | null>(null);

  // Reset camera view on demand
  useEffect(() => {
    if (resetCameraSignal === 0) return;
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const idx = Math.max(0, findIndexAtTime(dataset.timestamps, currentTsRef.current));
    const targetPos = latLonToVec3(dataset.lats[idx], dataset.lons[idx], 230);
    cam.position.copy(targetPos);
    ctrl.target.set(0, 0, 0);
    ctrl.update();
  }, [resetCameraSignal, dataset, currentTsRef]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#020611');

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.5, 4000);
    // Aim initially at the user's starting region
    const initIdx = Math.min(dataset.count - 1, Math.max(0, findIndexAtTime(dataset.timestamps, currentTsRef.current)));
    const initLat = dataset.lats[initIdx] ?? 20.0;
    const initLon = dataset.lons[initIdx] ?? 0.0;
    camera.position.copy(latLonToVec3(initLat, initLon, 235));
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.enablePan = false;
    controls.rotateSpeed = 0.55;
    controls.zoomSpeed = 0.9;
    controls.minDistance = GLOBE_RADIUS + 0.08; // ~5 km² viewport at max zoom
    controls.maxDistance = GLOBE_RADIUS * 4.6;
    controlsRef.current = controls;

    // Subtle lighting for dark globe depth
    scene.add(new THREE.AmbientLight(0x88b4e6, 0.85));
    const dirLight = new THREE.DirectionalLight(0xc2e2ff, 1.35);
    dirLight.position.set(220, 180, 260);
    scene.add(dirLight);
    const rimLight = new THREE.DirectionalLight(0x2866c8, 0.6);
    rimLight.position.set(-240, -120, -200);
    scene.add(rimLight);

    // Build scene layers
    const earth = buildStylizedEarth();
    scene.add(earth.group);

    const mapTileOverlay = new MapTileOverlay();
    scene.add(mapTileOverlay.group);

    const stars = buildStarfield(2200);
    scene.add(stars);

    const heatmapLayer = new SphericalHeatmapLayer(dataset);
    heatmapLayer.setViewport(height, renderer.getPixelRatio(), camera.fov);
    heatmapRef.current = heatmapLayer;
    scene.add(heatmapLayer.points);

    const pathLayer = new TravelPathLayer(dataset);
    scene.add(pathLayer.lines);

    const flightLayer = new FlightArcLayer(dataset.meta.flights, dataset.meta.baseTimestamp);
    scene.add(flightLayer.lines);

    // Current position glowing beacon + animated pulse ring
    const beaconGroup = new THREE.Group();
    const coreGeo = new THREE.SphereGeometry(0.62, 16, 16);
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xe6fbff });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    coreMesh.renderOrder = 8;
    beaconGroup.add(coreMesh);

    const ringGeo = new THREE.RingGeometry(0.9, 1.35, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.renderOrder = 8;
    beaconGroup.add(ringMesh);
    scene.add(beaconGroup);

    // Resize observer
    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      heatmapLayer.setViewport(h, renderer.getPixelRatio(), camera.fov);
    };
    window.addEventListener('resize', handleResize);

    // Animation loop
    let rafId = 0;
    let lastFrameMs = performance.now();
    let lastUiSyncMs = 0;
    const tmpPos = new THREE.Vector3();
    const tmpPos2 = new THREE.Vector3();
    const tmpDir = new THREE.Vector3();
    const camDir = new THREE.Vector3();
    const zAxis = new THREE.Vector3(0, 0, 1);

    const animate = (nowMs: number) => {
      rafId = requestAnimationFrame(animate);
      const dtSec = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
      lastFrameMs = nowMs;

      const s = settingsRef.current;

      // Advance playback clock
      if (isPlayingRef.current && speedRef.current > 0) {
        let nextTs = currentTsRef.current + dtSec * speedRef.current;
        if (nextTs >= s.rangeEndTs) {
          if (loopRef.current) {
            nextTs = s.rangeStartTs;
          } else {
            nextTs = s.rangeEndTs;
            isPlayingRef.current = false;
          }
        }
        currentTsRef.current = nextTs;
      }

      const curTs = Math.max(s.rangeStartTs, Math.min(s.rangeEndTs, currentTsRef.current));
      currentTsRef.current = curTs;

      const startIdx = Math.max(0, findIndexAtTime(dataset.timestamps, s.rangeStartTs));
      const curIdx = findIndexAtTime(dataset.timestamps, curTs);
      const activePointCount = Math.max(0, curIdx - startIdx + 1);

      // Compute smart layer opacities based on layerMode & density
      let lineOpacity = 0.92;
      let heatOpacity = 0.0;

      if (s.layerMode === 'lines') {
        lineOpacity = 0.95;
        heatOpacity = 0.0;
      } else if (s.layerMode === 'heatmap') {
        lineOpacity = 0.0;
        heatOpacity = 0.92;
      } else if (s.layerMode === 'both') {
        lineOpacity = 0.85;
        heatOpacity = 0.82;
      } else {
        // 'auto': crisp lines when sparse, smooth heatmap buildup as points accumulate
        const densityFactor = Math.min(1, Math.max(0, (activePointCount - 120) / 12000));
        heatOpacity = 0.22 + densityFactor * 0.72;
        lineOpacity = 0.96 - densityFactor * 0.34;
      }

      // Smoothly transition to high-res dark street/lake map tiles on deep zoom
      const tileOpacity = mapTileOverlay.update(camera.position, s.showDetailMap, camera.fov);
      earth.setDetailFade(tileOpacity);

      // Gently soften lines & heatmap (~18%) when street map is active so roads & labels stay legible
      const streetSoften = 1 - tileOpacity * 0.18;

      // Update WebGL layers
      pathLayer.update(s.rangeStartTs, curTs, s.trailWindowSec, s.colorMode, lineOpacity * streetSoften);
      flightLayer.update(s.rangeStartTs, curTs, s.showFlights);
      heatmapLayer.syncRange(startIdx, curIdx, heatOpacity * streetSoften, s.heatmapIntensity);

      // Position glowing beacon (interpolating smoothly along active ground segment)
      if (curIdx >= 0 && curIdx < dataset.count) {
        beaconGroup.visible = true;
        let lat = dataset.lats[curIdx];
        let lon = dataset.lons[curIdx];

        if (
          curIdx + 1 < dataset.count &&
          dataset.segStarts[curIdx + 1] === 0 &&
          dataset.timestamps[curIdx + 1] > dataset.timestamps[curIdx]
        ) {
          const frac = Math.min(
            1,
            Math.max(
              0,
              (curTs - dataset.timestamps[curIdx]) /
                (dataset.timestamps[curIdx + 1] - dataset.timestamps[curIdx])
            )
          );
          lat = lat + (dataset.lats[curIdx + 1] - lat) * frac;
          lon = lon + (dataset.lons[curIdx + 1] - lon) * frac;
        }

        latLonToVec3(lat, lon, GLOBE_RADIUS + 0.042, tmpPos);
        beaconGroup.position.copy(tmpPos);

        // Scale beacon proportionally to camera-to-beacon distance so it stays a constant screen size at all zoom levels
        const distToBeacon = camera.position.distanceTo(tmpPos);
        const scale = Math.max(0.0003, distToBeacon * 0.0055);
        coreMesh.scale.setScalar(scale);

        // Orient ring tangent to globe surface and pulse smoothly
        tmpDir.copy(tmpPos).normalize();
        ringMesh.quaternion.setFromUnitVectors(zAxis, tmpDir);
        const pulse = (nowMs * 0.0018) % 1;
        ringMesh.scale.setScalar(scale * (1 + pulse * 2.2));
        ringMat.opacity = (1 - pulse) * 0.65;

        // Smooth Follow Camera if enabled
        if (s.followCamera) {
          const desiredDist = camera.position.length();
          camDir.copy(camera.position).normalize();
          tmpPos2.copy(tmpDir);
          camDir.lerp(tmpPos2, Math.min(1, dtSec * 3.5)).normalize();
          camera.position.copy(camDir.multiplyScalar(desiredDist));
        }
      } else {
        beaconGroup.visible = false;
      }

      // Scale rotate speed, zoom speed, and camera near plane smoothly with altitude
      // so zooming down to ~5 km² feels silky with zero near-plane clipping or z-fighting
      const altitude = Math.max(0.03, camera.position.length() - (GLOBE_RADIUS + 0.035));
      controls.rotateSpeed = Math.min(0.65, Math.max(0.00035, (altitude / 140) * 0.55));
      controls.zoomSpeed = Math.min(0.95, Math.max(0.0025, (altitude / 45) * 0.9));

      const desiredNear = Math.min(0.5, Math.max(0.003, altitude * 0.12));
      if (Math.abs(camera.near - desiredNear) / camera.near > 0.15) {
        camera.near = desiredNear;
        camera.updateProjectionMatrix();
      }

      controls.update();

      renderer.render(scene, camera);

      // Sync React HUD readout at ~15 Hz
      if (nowMs - lastUiSyncMs >= 66) {
        lastUiSyncMs = nowMs;
        onTimeTickRef.current(curTs, Math.max(0, curIdx), isPlayingRef.current);
      }
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleResize);
      controls.dispose();
      mapTileOverlay.dispose();
      pathLayer.dispose();
      flightLayer.dispose();
      heatmapLayer.dispose();
      coreGeo.dispose();
      coreMat.dispose();
      ringGeo.dispose();
      ringMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [dataset, currentTsRef, isPlayingRef, speedRef, loopRef]);

  return <div ref={containerRef} className="globe-canvas-container" />;
};
