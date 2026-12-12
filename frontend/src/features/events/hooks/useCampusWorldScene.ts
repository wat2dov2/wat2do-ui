import { useCallback, useEffect, useRef, useState } from "react";
import type { CampusPlace, CampusWorldAsset } from "@/features/events/lib/campusWorld";
import { CampusWorldScene } from "@/features/events/lib/campusWorldScene";
import type { WorldView } from "@/features/events/lib/campusWorldGeometry";
import { controlBox } from "@/shared/config/controlBox";
import { useDarkMode } from "@/shared/hooks/useDarkMode";

const DEG = Math.PI / 180;
const NO_COVER = { right: 0, bottom: 0 };

/**
 * The 3D scene a campus map draws on its canvas, for as long as its world
 * stands. A theme switch makes it again in the new kit, where the last one
 * stood and clear of the same cover, so the view does not glide back. Effects
 * that hand the scene its state list `dark` too, so they run again on the new
 * one. `failed` once WebGL is missing or lost: the map shows its fallback.
 */
export function useCampusWorldScene({ world, places, cover = NO_COVER, onSelect }: {
  world: CampusWorldAsset | undefined;
  places: Map<string, CampusPlace> | undefined;
  /** What floats over the map's right side or bottom (a place card), which the view stays centred clear of. */
  cover?: { right: number; bottom: number };
  /** A press on a building with events (its place id), or on anything else (null). */
  onSelect: (placeId: string | null) => void;
}) {
  const { isDarkMode: dark } = useDarkMode();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CampusWorldScene | null>(null);
  const lastViewRef = useRef<WorldView | undefined>(undefined);
  const coverRef = useRef(cover);
  const onSelectRef = useRef(onSelect);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    onSelectRef.current = onSelect;
  });

  // The scene lives as long as its world; every callback it holds goes through refs or setters.
  useEffect(() => {
    if (!world || !places || !surfaceRef.current || !canvasRef.current || !overlayRef.current) return;
    const settings = controlBox.eventDiscovery.views.campus_world;
    let scene: CampusWorldScene;
    try {
      scene = new CampusWorldScene({
        canvas: canvasRef.current,
        surface: surfaceRef.current,
        overlay: overlayRef.current,
        world,
        places,
        limits: { minDistance: settings.min_distance_metres, maxDistance: settings.max_distance_metres, maxTilt: settings.max_tilt_degrees * DEG },
        slowFrameMs: settings.slow_frame_ms,
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        dark,
        view: lastViewRef.current,
        inset: coverRef.current,
        onSelect: placeId => onSelectRef.current(placeId),
        onContextLost: () => setFailed(true),
      });
    } catch {
      // No WebGL context after all (a blocked GPU, too many contexts).
      queueMicrotask(() => setFailed(true));
      return;
    }
    sceneRef.current = scene;
    return () => {
      lastViewRef.current = scene.currentView();
      sceneRef.current = null;
      scene.dispose();
    };
  }, [world, places, dark]);

  // The view stays centred clear of what covers the map.
  useEffect(() => {
    coverRef.current = cover;
    sceneRef.current?.setInset(cover);
  }, [cover, dark]);

  // The scene standing now (none before the world loads); stable, so callbacks and effects may hold it.
  const currentScene = useCallback(() => sceneRef.current, []);
  return { surfaceRef, canvasRef, overlayRef, currentScene, dark, failed };
}
