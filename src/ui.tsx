import {
  Box,
  Canvas,
  Text,
  Window,
  createCanvas,
  mount,
  styles,
  useEffect,
  useSetting,
  useState,
} from "longshot/ui";
import {
  Badge,
  BindingRow,
  Button,
  Card,
  Checkbox,
  Choice,
  Divider,
  Field,
  HelpLine,
  Note,
  Page,
  PageBody,
  Row,
  Section,
  Slider,
} from "longshot/ui/kit";
import type { KeybindValue, SettingId, Vec3 } from "longshot";
import permissions from "longshot/permissions";
import {
  DEFAULT_SCORING,
  type ScoredCandidate,
  type ScoringConfig,
  heatColor,
  isoContourPoints,
  priorityModeFromChoice,
  receiverOwnedModeFromChoice,
} from "./scoring.ts";

export interface UiLiveSnapshot {
  readonly linkPos: Vec3 | null;
  readonly aimYawDeg: number | null;
  readonly rangeM: number;
  readonly scoring: ScoringConfig;
  readonly candidates: readonly ScoredCandidate[];
  readonly lockedKey: string | null;
  readonly stickyActive: boolean;
}

type SnapshotListener = () => void;

const RADAR_SIZE = 224;
const RADAR_ISO_LEVELS = [
  0.04, 0.09, 0.15, 0.22, 0.30, 0.38, 0.46, 0.54, 0.62, 0.70, 0.78, 0.85, 0.91, 0.96,
] as const;

const SWITCH_MODE_OPTIONS = [
  "Elden Ring (Analogico + Mouse)",
  "Toque no Analogico (Dark Souls)",
  "Posicao da Camera",
  "Setinha (D-Pad)",
] as const;

const FOLLOW_PRESET_OPTIONS = [
  "Breath of the Wild",
  "Elden Ring",
  "Mario Odyssey",
  "Personalizado",
] as const;

const CONE_STYLE_OPTIONS = [
  "Planos + Linhas",
  "Somente Linhas",
  "Somente Planos",
] as const;

const PRIORITY_MODE_OPTIONS = [
  "Equilibrado — Jogo + Mira (Recomendado)",
  "Respeitar prioridades do jogo (Nativo)",
  "Mira dominante + anti-tremor",
  "Gradiente puro (100% igual ao Heatmap)",
] as const;

const RECEIVER_OWNED_MODE_OPTIONS = [
  "Respeitar zonas do jogo (Recomendado)",
  "Ampliar alcance sem alterar cone",
  "Aplicar alcance e cone a tudo (Avancado)",
] as const;

const OVERLAY_RANK_MODE_OPTIONS = [
  "Ordem real da engine (Navi)",
  "Ordem pura do gradiente Multiply",
] as const;

const radarCanvas = createCanvas();

let openState = false;
const openListeners = new Set<(open: boolean) => void>();

let latestSnapshot: UiLiveSnapshot = {
  linkPos: null,
  aimYawDeg: null,
  rangeM: 20,
  scoring: DEFAULT_SCORING,
  candidates: [],
  lockedKey: null,
  stickyActive: false,
};
const snapListeners = new Set<SnapshotListener>();

export function isPanelOpen(): boolean {
  return openState;
}

export function setPanelOpen(next: boolean): void {
  if (openState === next) return;
  openState = next;
  if (next) {
    drawRadar(latestSnapshot);
  }
  if (panelMount) {
    if (next) panelMount.open();
    else panelMount.close();
  }
  for (const fn of openListeners) fn(next);
}

export function togglePanel(): void {
  setPanelOpen(!openState);
}

export function publishUiSnapshot(snap: UiLiveSnapshot): void {
  latestSnapshot = snap;
  if (!openState) return;
  drawRadar(snap);
  for (const fn of snapListeners) fn();
}

function drawRadar(snap: UiLiveSnapshot): void {
  if (!permissions.has("ui.window")) return;
  radarCanvas.redraw((d) => {
    const cx = RADAR_SIZE / 2;
    const cy = RADAR_SIZE / 2;
    const radiusPx = RADAR_SIZE * 0.44;
    const rangeM = Math.max(1, snap.rangeM);
    const scale = radiusPx / rangeM;

    d.rect({
      x: 0,
      y: 0,
      w: RADAR_SIZE,
      h: RADAR_SIZE,
      radius: 10,
      fill: "#0e7472e6",
      stroke: "#334155",
      lineWidth: 1.5,
    });

    for (const level of RADAR_ISO_LEVELS) {
      const samples = isoContourPoints(level, snap.scoring, rangeM, 52);
      if (samples.length < 3) continue;

      const points: [number, number][] = [];
      for (const s of samples) {
        const rad = (s.angleDeg * Math.PI) / 180;
        const px = cx + Math.sin(rad) * s.dist * scale;
        const py = cy - Math.cos(rad) * s.dist * scale;
        points.push([px, py]);
      }
      const fillAlpha = Math.round(135 + level * 95);
      d.path({
        points,
        closed: true,
        fill: heatColor(level, fillAlpha),
      });
    }

    for (const f of [0.33, 0.66, 1.0]) {
      d.circle({ x: cx, y: cy, r: radiusPx * f, stroke: "#ffffff28", lineWidth: 1 });
    }

    const maxRad = (snap.scoring.maxAngle * Math.PI) / 180;
    const ex = Math.sin(maxRad) * radiusPx;
    const ey = Math.cos(maxRad) * radiusPx;
    d.line({ x1: cx, y1: cy, x2: cx - ex, y2: cy - ey, color: "#facc15cc", lineWidth: 1.4 });
    d.line({ x1: cx, y1: cy, x2: cx + ex, y2: cy - ey, color: "#facc15cc", lineWidth: 1.4 });

    d.circle({ x: cx, y: cy, r: 5, fill: "#05070d", stroke: "#ffffffcc", lineWidth: 1.2 });

    if (snap.linkPos && snap.aimYawDeg !== null) {
      const camRad = (snap.aimYawDeg * Math.PI) / 180;
      const fx = Math.sin(camRad);
      const fz = Math.cos(camRad);
      const rx = -Math.cos(camRad);
      const rz = Math.sin(camRad);

      for (let i = 0; i < Math.min(10, snap.candidates.length); i++) {
        const c = snap.candidates[i];
        const dx = c.position.x - snap.linkPos.x;
        const dz = c.position.z - snap.linkPos.z;
        const fwd = dx * fx + dz * fz;
        const rgt = dx * rx + dz * rz;
        const px = cx + rgt * scale;
        const py = cy - fwd * scale;
        const isLocked = snap.lockedKey === c.actor.key;
        const color = isLocked ? "#f87171" : i === 0 ? "#fde047" : "#38bdf8";
        d.circle({
          x: px,
          y: py,
          r: i === 0 || isLocked ? 5 : 4,
          fill: color,
          stroke: "#0f172a",
          lineWidth: 1,
        });
        d.text(`#${i + 1}`, {
          x: px,
          y: py - 14,
          size: 11,
          weight: "bold",
          align: "center",
          color,
          shadow: "#000000",
        });
      }
    }
  });
}

const s = styles({
  featuredCard: {
    border: { top: 2, right: 2, bottom: 2, left: 2 },
    borderColor: "$accent",
    padding: "$space.3",
    gap: "$space.2",
  },
  sectionDesc: {
    margin: { bottom: "$space.1" },
  },
  disabledBlock: {
    opacity: 0.45,
  },
  radarRow: {
    flexDirection: "row",
    gap: "$space.4",
    alignItems: "center",
    padding: "$space.2",
  },
  radarBox: {
    size: { width: RADAR_SIZE, height: RADAR_SIZE },
    flexShrink: 0,
  },
  radarInfo: {
    flexGrow: 1,
    gap: "$space.1",
  },
});

function ToggleSetting({
  id,
  label,
  help,
  disabled = false,
}: {
  id: Extract<
    SettingId,
    | "enabled"
    | "keepDuringLockOn"
    | "darkSoulsEnabled"
    | "switchOffscreenTargets"
    | "lockCameraDuringLockOn"
    | "stickyToggleEnabled"
    | "autoSwitchOnDeath"
    | "followCameraEnabled"
    | "showOverlay"
    | "autoOverlayWhileTuning"
  >;
  label: string;
  help: string;
  disabled?: boolean;
}) {
  const [val, setVal] = useSetting(id);
  return (
    <Checkbox
      label={label}
      focusKey={id}
      help={help}
      value={Boolean(val)}
      disabled={disabled}
      onChange={(next) => setVal(next)}
      onReset={() => setVal(null)}
    />
  );
}

function SliderSetting({
  id,
  label,
  help,
  min,
  max,
  step,
  unit,
  disabled = false,
}: {
  id: Extract<
    SettingId,
    | "lineWeight"
    | "distanceWeight"
    | "angleWeight"
    | "maxAngle"
    | "rangeScale"
    | "maxDistance"
    | "flickThreshold"
    | "mouseFlickThreshold"
    | "switchCooldownMs"
    | "followSpeed"
    | "followAntiWhipAngle"
    | "followManualYieldSec"
    | "followMinSpeed"
    | "followPitchReturn"
    | "overlayRange"
  >;
  label: string;
  help: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled?: boolean;
}) {
  const [val, setVal] = useSetting(id);
  return (
    <Field label={label} style={disabled ? s.disabledBlock : undefined}>
      <Slider
        label={label}
        focusKey={id}
        help={help}
        min={min}
        max={max}
        step={step}
        unit={unit}
        value={Number(val)}
        disabled={disabled}
        onChange={(next) => setVal(next)}
        onReset={() => setVal(null)}
      />
    </Field>
  );
}

function ChoiceSetting({
  id,
  label,
  help,
  options,
  disabled = false,
}: {
  id: Extract<
    SettingId,
    "switchMode" | "followPreset" | "coneStyle" | "priorityMode" | "receiverOwnedMode" | "overlayRankMode"
  >;
  label: string;
  help: string;
  options: readonly string[];
  disabled?: boolean;
}) {
  const [val, setVal] = useSetting(id);
  return (
    <Field label={label} style={disabled ? s.disabledBlock : undefined}>
      <Choice
        label={label}
        focusKey={id}
        help={help}
        options={options}
        value={Number(val)}
        disabled={disabled}
        onChange={(idx) => setVal(idx as never)}
        onReset={() => setVal(null)}
      />
    </Field>
  );
}

function KeybindSetting({
  id,
  label,
  help,
  disabled = false,
}: {
  id: Extract<SettingId, "stickyLockKey" | "panelKey">;
  label: string;
  help: string;
  disabled?: boolean;
}) {
  const [val, setVal] = useSetting(id);
  const kb: KeybindValue =
    val && typeof val === "object" ? (val as KeybindValue) : { key: null, pad: null };
  return (
    <BindingRow
      label={label}
      focusKey={id}
      help={help}
      disabled={disabled}
      keyValue={kb.key ?? ""}
      padValue={kb.pad ?? ""}
      pad={true}
      onKey={(k) => setVal({ key: k || null, pad: kb.pad })}
      onPad={(p) => setVal({ key: kb.key, pad: p || null })}
      onReset={() => setVal(null)}
    />
  );
}

function LiveRadarCard({ disabled = false }: { disabled?: boolean }) {
  const [, setTick] = useState(0);
  const [lineW] = useSetting("lineWeight");
  const [distW] = useSetting("distanceWeight");
  const [angleW] = useSetting("angleWeight");
  const [maxA] = useSetting("maxAngle");
  const [rangeScale] = useSetting("rangeScale");
  const [maxDist] = useSetting("maxDistance");
  const [priorityMode] = useSetting("priorityMode");
  const [receiverOwnedMode] = useSetting("receiverOwnedMode");
  const [overlayR] = useSetting("overlayRange");

  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    snapListeners.add(bump);
    return () => {
      snapListeners.delete(bump);
    };
  }, []);

  const effRange = Number(overlayR) > 0 ? Number(overlayR) : Number(maxDist);
  const prioIdx = Number(priorityMode ?? 0);

  useEffect(() => {
    drawRadar({
      ...latestSnapshot,
      scoring: {
        lineWeight: Number(lineW),
        distanceWeight: Number(distW),
        angleWeight: Number(angleW),
        maxAngle: Number(maxA),
        rangeScale: Number(rangeScale),
        maxDistance: Number(maxDist),
        priorityMode: priorityModeFromChoice(prioIdx),
        receiverOwnedMode: receiverOwnedModeFromChoice(Number(receiverOwnedMode ?? 0)),
      },
      rangeM: effRange,
    });
  }, [lineW, distW, angleW, maxA, rangeScale, maxDist, prioIdx, receiverOwnedMode, effRange]);

  const top = latestSnapshot.candidates[0];
  return (
    <Box style={[s.radarRow, disabled && s.disabledBlock]}>
      <Canvas canvas={radarCanvas} style={s.radarBox} />
      <Box style={[s.radarInfo, { flexDirection: "column" }]}>
        <Text style={{ fontWeight: "bold", color: "$inkBright" }}>
          Gradiente Multiply (Radial x Corredor x Cone)
        </Text>
        <Text style={{ color: "$muted", fontSize: "$text.small" }}>
          {`Linha^${Number(lineW).toFixed(2)} x Radial^${Number(distW).toFixed(2)} x Ang^${Number(angleW).toFixed(2)} | Cone +/-${Number(maxA)}°`}
        </Text>
        <Text style={{ color: "$muted", fontSize: "$text.small" }}>
          {`Prioridade: ${PRIORITY_MODE_OPTIONS[prioIdx] ?? PRIORITY_MODE_OPTIONS[0]}`}
        </Text>
        <Text style={{ color: top ? "$good" : "$muted", fontSize: "$text.small" }}>
          {top
            ? `Melhor alvo #1: score ${top.score.toFixed(2)} (${top.dist3d.toFixed(1)} m, ${Math.round(top.angleDeg)}°)`
            : "Nenhum alvo detectado no raio"}
        </Text>
        <Text style={{ color: latestSnapshot.stickyActive ? "$accent" : "$muted", fontSize: "$text.small" }}>
          {latestSnapshot.stickyActive
            ? "Lock-on fixo (R3): ATIVO"
            : "Lock-on fixo: pronto (ZL + R3 coexistem)"}
        </Text>
      </Box>
    </Box>
  );
}

function ModSettingsContent({ hosted }: { hosted: boolean }) {
  const [enabled] = useSetting("enabled");
  const [darkSoulsEnabled] = useSetting("darkSoulsEnabled");
  const [switchMode] = useSetting("switchMode");
  const [stickyToggleEnabled] = useSetting("stickyToggleEnabled");
  const [followEnabled] = useSetting("followCameraEnabled");
  const [followPreset] = useSetting("followPreset");
  const [showOverlay, setShowOverlay] = useSetting("showOverlay");
  const [autoOverlay] = useSetting("autoOverlayWhileTuning");

  const [, setLineW] = useSetting("lineWeight");
  const [, setDistW] = useSetting("distanceWeight");
  const [, setAngleW] = useSetting("angleWeight");
  const [, setMaxA] = useSetting("maxAngle");
  const [, setRangeScale] = useSetting("rangeScale");
  const [, setMaxDist] = useSetting("maxDistance");
  const [, setPriorityMode] = useSetting("priorityMode");
  const [, setReceiverOwnedMode] = useSetting("receiverOwnedMode");

  const aimOn = Boolean(enabled);
  const dsOn = Boolean(darkSoulsEnabled);
  const switchIdx = Number(switchMode ?? 0);
  const stickyOn = Boolean(stickyToggleEnabled);
  const followOn = Boolean(followEnabled);
  const overlayOn = Boolean(showOverlay) || Boolean(autoOverlay);

  const stickFlickDisabled = !dsOn || (switchIdx !== 0 && switchIdx !== 1);
  const mouseFlickDisabled = !dsOn || switchIdx !== 0;
  const cameraLockDisabled = dsOn && switchIdx === 2;

  const applyFullGamePreset = () => {
    setLineW(0.40);
    setDistW(0.70);
    setAngleW(0.25);
    setMaxA(60);
    setRangeScale(1.8);
    setMaxDist(22);
    setPriorityMode(0);
    setReceiverOwnedMode(0);
  };

  const applyPureGradientPreset = () => {
    setLineW(0.45);
    setDistW(0.75);
    setAngleW(0.0);
    setMaxA(65);
    setRangeScale(2.0);
    setMaxDist(20);
    setPriorityMode(3);
    setReceiverOwnedMode(0);
  };

  const applyClassicSafePreset = () => {
    setLineW(0.25);
    setDistW(1.0);
    setAngleW(0.5);
    setMaxA(70);
    setRangeScale(1.3);
    setMaxDist(18);
    setPriorityMode(1);
    setReceiverOwnedMode(0);
  };

  return (
    <PageBody page="camera_target_lock_main">
      {/* 1. Destaque: Lock-On Baseado na Camera */}
      <Card style={s.featuredCard}>
        <Row justify="between" align="center" gap="$space.2">
          <Text style={{ fontWeight: "bold", color: "$inkBright" }}>
            Funcao Principal — Mira & Lock-On pela Camera
          </Text>
          <Badge tone="accent">{aimOn ? "PRINCIPAL • ATIVO" : "PRINCIPAL • OFF"}</Badge>
        </Row>
        <Section
          id="sec_camera_lock"
          title="Lock-On Baseado na Camera"
          value={aimOn ? "Ativo" : "Desativado"}
          rule
        >
          <Note tone="muted" small style={s.sectionDesc}>
            Direciona a fadinha (pre-lock da Navi) e o primeiro Z-Target para onde a camera aponta,
            usando o gradiente Multiply (corredor central x proximidade radial x cone inicial).
          </Note>
          <ToggleSetting
            id="enabled"
            label="Mira pela direcao da camera"
            help="Ativa a mira pela camera e o calculo de prioridade pelo gradiente Multiply no pre-lock."
          />
          {!hosted ? <LiveRadarCard disabled={!aimOn} /> : null}
          <SliderSetting
            id="lineWeight"
            label="Peso da linha central (corredor)"
            help="Gradiente perpendicular a linha de mira a frente da camera (cria o corredor vertical da referencia)."
            min={0}
            max={2.0}
            step={0.05}
            disabled={!aimOn}
          />
          <SliderSetting
            id="distanceWeight"
            label="Peso radial (proximidade)"
            help="Importancia da proximidade ao redor do Link multiplicada pelo corredor central."
            min={0}
            max={4}
            step={0.05}
            disabled={!aimOn}
          />
          <SliderSetting
            id="angleWeight"
            label="Peso angular (mistura de cone)"
            help="Mistura opcional de cone angular alem da linha central + radial (0 = formato puro da referencia)."
            min={0}
            max={16}
            step={0.25}
            disabled={!aimOn}
          />
          <SliderSetting
            id="maxAngle"
            label="Abertura do cone (pre-lock / lock inicial)"
            help="Limita apenas a Navi inicial e o primeiro Z-Target. Depois de travado, qualquer inimigo visivel pode ser intercalado."
            min={10}
            max={180}
            step={5}
            unit="°"
            disabled={!aimOn}
          />
          <SliderSetting
            id="rangeScale"
            label="Multiplicador de alcance"
            help="Escala o raio de deteccao nativo dos alvos para travar em inimigos mais distantes."
            min={0.5}
            max={4.0}
            step={0.1}
            unit="x"
            disabled={!aimOn}
          />
          <SliderSetting
            id="maxDistance"
            label="Alcance maximo de lock-on"
            help="Distancia maxima em metros considerada no lock inicial, no radar e nos marcadores (chefes com raio nativo maior preservam o alcance original)."
            min={8}
            max={45}
            step={1}
            unit=" m"
            disabled={!aimOn}
          />
          <ChoiceSetting
            id="priorityMode"
            label="Prioridade entre tipos de alvo"
            help="Define como misturar o gradiente Multiply com as faixas nativas [min, max] e histerese (s15) entre inimigos, NPCs, placas e espantalhos."
            options={PRIORITY_MODE_OPTIONS}
            disabled={!aimOn}
          />
          <ChoiceSetting
            id="receiverOwnedMode"
            label="Zonas proprias de atores (placas, lojas, chefes)"
            help="Controla cones/alcances proprios do ator (exp=False: Ganon 145°, lojistas 45°, placas apenas de frente)."
            options={RECEIVER_OWNED_MODE_OPTIONS}
            disabled={!aimOn}
          />
          <ToggleSetting
            id="keepDuringLockOn"
            label="Atualizar direcao continua durante lock-on"
            help="Mantem a direcao da camera ativa no scorer mesmo enquanto voce ja esta travado."
            disabled={!aimOn}
          />
          <Row justify="end" gap="$space.2">
            {!hosted ? (
              <Button variant="secondary" onPress={() => setShowOverlay(!showOverlay)}>
                {showOverlay ? "Ocultar Heatmap 3D" : "Mostrar Heatmap 3D"}
              </Button>
            ) : null}
            <Button variant="secondary" disabled={!aimOn} onPress={applyClassicSafePreset}>
              Classico Seguro
            </Button>
            <Button variant="secondary" disabled={!aimOn} onPress={applyPureGradientPreset}>
              Gradiente Puro
            </Button>
            <Button variant="primary" disabled={!aimOn} onPress={applyFullGamePreset}>
              Jogo Completo (Rec.)
            </Button>
          </Row>
        </Section>
      </Card>

      {/* 2. Mira & Troca de Alvos Estilo Dark Souls */}
      <Section
        id="sec_dark_souls"
        title="Mira Estilo Dark Souls / Elden Ring"
        value={dsOn ? "Ativo" : stickyOn ? "Somente R3" : "Desativado"}
        rule
      >
        <Note tone="muted" small style={s.sectionDesc}>
          Depois do lock-on inicial, permite pular entre qualquer inimigo visivel no campo de visao
          (mesmo fora do cone inicial) e traz lock fixo por clique convivendo com o gatilho ZL.
        </Note>
        <ToggleSetting
          id="darkSoulsEnabled"
          label="Modo Dark Souls (troca de alvo na tela)"
          help="Habilita a troca dinamica entre alvos visiveis sem soltar o Z-Target."
        />
        <ToggleSetting
          id="switchOffscreenTargets"
          label="Trocar para alvos fora da tela (laterais)"
          help="Permite trocar para inimigos/alvos ao seu lado dentro do alcance mesmo fora do campo de visao da camera (priorizando quem esta na tela e a frente)."
          disabled={!dsOn}
        />
        <ChoiceSetting
          id="switchMode"
          label="Forma de trocar alvo"
          help="Elden Ring: toque no analogico ou mouse. Toque no Analogico: apenas analogico. Posicao da Camera: gira a camera livre. Setinha: D-Pad."
          options={SWITCH_MODE_OPTIONS}
          disabled={!dsOn}
        />
        <ToggleSetting
          id="autoSwitchOnDeath"
          label="Auto-trocar quando o alvo morrer"
          help="Pula automaticamente para o proximo inimigo visivel quando o alvo atual e derrotado."
          disabled={!dsOn}
        />
        <SliderSetting
          id="flickThreshold"
          label="Sensibilidade do toque (analogico)"
          help="Quanto inclinar o analogico direito para disparar uma troca de alvo."
          min={0.25}
          max={0.95}
          step={0.05}
          disabled={stickFlickDisabled}
        />
        <SliderSetting
          id="mouseFlickThreshold"
          label="Sensibilidade do toque (mouse)"
          help="Deslocamento horizontal do mouse (no modo Elden Ring) para trocar para o alvo vizinho."
          min={10}
          max={200}
          step={5}
          disabled={mouseFlickDisabled}
        />
        <SliderSetting
          id="switchCooldownMs"
          label="Intervalo entre trocas"
          help="Tempo minimo em milissegundos entre duas trocas consecutivas."
          min={120}
          max={700}
          step={20}
          unit=" ms"
          disabled={!dsOn}
        />
        <ToggleSetting
          id="lockCameraDuringLockOn"
          label="Travar camera livre durante lock-on"
          help={
            cameraLockDisabled
              ? "Desativado automaticamente no modo Posicao da Camera porque a camera precisa girar livre."
              : "Impede o mouse/analogico de girar a camera solta enquanto travado (estilo Dark Souls)."
          }
          disabled={cameraLockDisabled}
        />
        <Divider />
        <ToggleSetting
          id="stickyToggleEnabled"
          label="Lock-On fixo por clique (R3 / atalho)"
          help="Um clique trava ou destrava no alvo sem precisar segurar o gatilho ZL."
        />
        <KeybindSetting
          id="stickyLockKey"
          label="Botao de Lock-On fixo"
          help="Tecla ou botao do controle para ligar/desligar o lock-on fixo."
          disabled={!stickyOn}
        />
      </Section>

      {/* 3. Ajuste de Camera (Acompanhamento BotW) */}
      <Section
        id="sec_follow_camera"
        title="Ajuste de Camera (Acompanhamento BotW)"
        value={followOn ? FOLLOW_PRESET_OPTIONS[Number(followPreset ?? 0)] : "Desativado"}
        rule
      >
        <Note tone="muted" small style={s.sectionDesc}>
          Suaviza e gira a camera automaticamente atras da direcao em que o Link caminha, inspirada em
          Breath of the Wild, Elden Ring e Mario Odyssey, parando sempre que voce assume o controle.
        </Note>
        <ToggleSetting
          id="followCameraEnabled"
          label="Camera adaptativa ao movimento"
          help="Ativa o acompanhamento suave da camera atras da direcao de caminhada do Link."
        />
        <ChoiceSetting
          id="followPreset"
          label="Estilo da camera adaptativa"
          help="Presets baseados em jogos modernos (BotW = equilibrado, Elden Ring = suave, Mario Odyssey = rapido)."
          options={FOLLOW_PRESET_OPTIONS}
          disabled={!followOn}
        />
        <SliderSetting
          id="followSpeed"
          label="Velocidade de acompanhamento"
          help="Velocidade maxima (graus por segundo) com que a camera se alinha ao correr lateralmente."
          min={0}
          max={180}
          step={5}
          unit="°/s"
          disabled={!followOn}
        />
        <SliderSetting
          id="followAntiWhipAngle"
          label="Zona morta anti-chicote"
          help="Evita giro brusco de 180° quando voce corre direto na direcao da camera."
          min={0}
          max={90}
          step={5}
          unit="°"
          disabled={!followOn}
        />
        <SliderSetting
          id="followManualYieldSec"
          label="Pausa apos controle manual"
          help="Segundos de pausa antes de retomar o acompanhamento depois que voce mexe na camera."
          min={0.2}
          max={3.0}
          step={0.1}
          unit=" s"
          disabled={!followOn}
        />
        <SliderSetting
          id="followMinSpeed"
          label="Velocidade minima para girar"
          help="Ignora pequenos ajustes quando o Link esta parado ou andando devagar."
          min={0.2}
          max={4.0}
          step={0.1}
          unit=" m/s"
          disabled={!followOn}
        />
        <SliderSetting
          id="followPitchReturn"
          label="Retorno vertical suave"
          help="Forca (0 = desligado) para recentralizar aos poucos o angulo vertical da camera ao correr."
          min={0}
          max={1}
          step={0.1}
          disabled={!followOn}
        />
        <Note tone="muted" small style={!followOn ? s.disabledBlock : undefined}>
          Mudar qualquer slider acima troca o estilo para Personalizado automaticamente.
        </Note>
      </Section>

      {/* 4. Visualizador & Debug Visual */}
      <Section
        id="sec_visual_debug"
        title="Visualizador & Debug Visual (Heatmap 3D)"
        value={overlayOn ? "Visivel" : "Oculto"}
        rule
      >
        <Note tone="muted" small style={s.sectionDesc}>
          Ferramentas visuais para calibrar o gradiente ao vivo: desenha curvas isometricas de
          prioridade em 360°, as bordas do cone de pre-lock e o score sobre cada alvo na tela.
        </Note>
        <ToggleSetting
          id="showOverlay"
          label="Mostrar heatmap isometrico 3D"
          help="Mantem as curvas de prioridade e os marcadores visiveis no mundo mesmo com o painel fechado."
        />
        <ToggleSetting
          id="autoOverlayWhileTuning"
          label="Auto-ativar heatmap com painel aberto"
          help="Mostra automaticamente as curvas 3D no chao sempre que a janela de calibracao (F7) estiver aberta."
        />
        <ChoiceSetting
          id="coneStyle"
          label="Estilo visual do cone 3D"
          help="Escolha se as bordas do cone inicial serao desenhadas como planos, linhas ou ambos."
          options={CONE_STYLE_OPTIONS}
          disabled={!overlayOn}
        />
        <SliderSetting
          id="overlayRange"
          label="Raio extra de exibicao do overlay"
          help="Raio visual em metros das curvas no chao (0 = acompanha o alcance maximo de lock-on)."
          min={0}
          max={35}
          step={1}
          unit=" m"
          disabled={!overlayOn}
        />
        <ChoiceSetting
          id="overlayRankMode"
          label="Numeracao dos marcadores (#1, #2...)"
          help="Mostra a ordem real escolhida pela engine (Navi) ou a ordem pura do gradiente Multiply."
          options={OVERLAY_RANK_MODE_OPTIONS}
          disabled={!overlayOn}
        />
        <KeybindSetting
          id="panelKey"
          label="Atalho do painel flutuante e radar"
          help="Tecla ou botao para abrir/fechar a janela flutuante com radar 2D ao vivo."
        />
      </Section>
    </PageBody>
  );
}

function PanelWindow() {
  return (
    <Window
      title="Camera Target Lock — Calibracao & Gradiente"
      width={740}
      height={740}
      resizable
      closeOn="panelKey"
      onOpen={() => {
        openState = true;
        drawRadar(latestSnapshot);
        for (const fn of openListeners) fn(true);
      }}
      onClose={() => {
        openState = false;
        for (const fn of openListeners) fn(false);
      }}
    >
      <Page>
        <ModSettingsContent hosted={false} />
        <Divider />
        <HelpLine placeholder="Passe o mouse ou foque um controle para ver sua explicacao e dependencias." />
      </Page>
    </Window>
  );
}

function HostedSettingsPage() {
  return (
    <Page hints={[{ action: "confirm", label: "Alterar" }]}>
      <ModSettingsContent hosted={true} />
    </Page>
  );
}

let panelMount: ReturnType<typeof mount> | null = null;
let settingsPageMount: ReturnType<typeof mount> | null = null;

export function mountTuningPanel(): { ensureMounted: () => void; dispose: () => void } {
  const ensureMounted = () => {
    if (permissions.has("ui.window") && panelMount === null) {
      panelMount = mount(<PanelWindow />, { open: false });
    }
    if (permissions.has("ui.settings") && settingsPageMount === null) {
      settingsPageMount = mount(<HostedSettingsPage />, { surface: "settings" });
    }
  };
  ensureMounted();
  return {
    ensureMounted,
    dispose: () => {
      openState = false;
      panelMount?.unmount();
      panelMount = null;
      settingsPageMount?.unmount();
      settingsPageMount = null;
      openListeners.clear();
      snapListeners.clear();
    },
  };
}
