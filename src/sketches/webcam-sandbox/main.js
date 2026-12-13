import p5 from "p5";
import ml5 from "ml5";
import Matter from "matter-js";
import { OneEuroFilter } from "./oneEuroFilter.js";
import { bodyDistance, bodyNormal, convexHull, partColliderPoints, polygonArea, traceOutline } from "./bodyShape.js";

new p5((p) => {
  const W = 640;
  const H = 480;

  // Pose stabilisation
  // SINGLEPOSE_THUNDER is the most accurate MoveNet model (slower than the default MULTIPOSE_LIGHTNING).
  const MODEL_TYPE = "SINGLEPOSE_THUNDER";
  const SHOW_CONFIDENCE = 0.4;  // a hidden keypoint must reach this to appear...
  const HIDE_CONFIDENCE = 0.2;  // ...but a visible one stays until it drops below this (hysteresis)
  const HOLD_MS = 400;          // keep a lost keypoint at its last position for this long before hiding it
  // One Euro filter on keypoint positions (pixels): steady when still, responsive when moving
  const FILTER_MIN_CUTOFF = 1.0;  // Hz. Lower = steadier when still, but laggier
  const FILTER_BETA = 0.02;       // Higher = less lag on fast movement
  const FILTER_D_CUTOFF = 1.0;    // Hz. Smoothing of the speed estimate

  // Rain
  const BALL_RADIUS = 3;
  const MAX_BALLS = 300;        // performance cap
  const SPAWN_PER_FRAME = 1;
  const NOISE_SCALE = 0.00005;    // spatial scale of the Perlin drift field
  const NOISE_TIME = 0.000004;    // how fast the drift field changes (per ms)
  const NOISE_FORCE = 0.00005;   // max sideways push per unit mass (gravity is 0.0005 at GRAVITY 0.5)
  const GRAVITY = 0.3;          // Matter default is 1

  // MoveNet keypoints 0-4 are the face (nose, eyes, ears); only body keypoints get joint dots.
  const FIRST_BODY_KEYPOINT = 5;

  // Body shape: rounded convex parts that are both the Matter colliders and the drawn outline
  const LIMB_RADIUS = 9;        // px. Half the thickness of arms and legs
  const TORSO_ROUNDING = 8;     // px. Corner radius grown onto the shoulder/hip polygon
  const NECK_RADIUS_PER_HEAD = 0.45; // neck thickness relative to head radius
  const OUTLINE_CELL = 6;       // px. Marching-squares grid spacing for the outline
  const OUTLINE_BLEND = 12;     // px. How softly parts merge in the drawn outline (0 = hard union)
  const OUTLINE_SMOOTHING = 2;  // Chaikin corner-cutting passes on the outline

  // Torso: convex hull of shoulders + hips, valid in any orientation (upside down, side-on...)
  const TORSO_KEYPOINTS = [5, 6, 12, 11];
  const MIN_TORSO_AREA = 100;   // px². Smaller (e.g. side-on, collapsed) torsos are dropped
  // Head: circle centred on the visible face keypoints
  const HEAD_KEYPOINTS = [0, 1, 2, 3, 4];
  const EARS = [3, 4];
  const HEAD_RADIUS_PER_EAR_GAP = 0.75;      // radius as a fraction of ear-to-ear distance
  const HEAD_RADIUS_PER_SHOULDER_GAP = 0.35; // fallback when both ears aren't visible
  const HEAD_RADIUS_MIN = 10;
  const HEAD_RADIUS_MAX = 150;
  // Limbs
  const LIMB_CONNECTIONS = [
    // arms
    [5,7],[7,9],[6,8],[8,10],
    // legs
    [11,13],[13,15],[12,14],[14,16],
  ];

  let video;
  let bodyPose;
  let poses = [];
  let poseCount = 0;      // increments on every detection result
  let poseTime = 0;       // ms timestamp of the latest result
  let cameraReady = false;
  let modelReady = false;
  let statusMessage = "Requesting camera access...";

  // View mode, toggled with the spacebar:
  //   "live" = balls only, on black
  //   "dev"  = webcam, skeleton/collider shapes and balls, plus status text
  let viewMode = "dev";

  // Smoothed keypoints, one per MoveNet keypoint: { x, y, visible, lastSeen }
  const makeFilter = () => new OneEuroFilter({
    minCutoff: FILTER_MIN_CUTOFF, beta: FILTER_BETA, dCutoff: FILTER_D_CUTOFF,
  });
  const smoothed = Array.from({ length: 17 }, () => ({
    x: 0, y: 0, visible: false, lastSeen: -Infinity,
    fx: makeFilter(), fy: makeFilter(),
  }));
  let lastFilteredCount = 0;
  let lastFilteredTime = 0;

  let engine;
  let balls = [];
  // Body parts for this frame (see bodyShape.js), rebuilt from the smoothed keypoints
  let parts = [];
  // Outline loops for drawing
  let outline = [];
  // Static Matter colliders, one per part slot, reused between frames: Map(slotName -> { body, inWorld })
  const colliders = new Map();

  function spawnBalls() {
    for (let i = 0; i < SPAWN_PER_FRAME && balls.length < MAX_BALLS; i++) {
      const ball = Matter.Bodies.circle(p.random(W), -BALL_RADIUS, BALL_RADIUS, {
        restitution: 0.6,
        friction: 0.05,
        frictionAir: 0.01,
      });
      Matter.Composite.add(engine.world, ball);
      balls.push(ball);
    }
  }

  // Push each ball sideways using a Perlin noise field so the rain drifts as it falls.
  function applyNoiseDrift() {
    const t = p.millis() * NOISE_TIME;
    for (const ball of balls) {
      const n = p.noise(ball.position.x * NOISE_SCALE, ball.position.y * NOISE_SCALE, t);
      Matter.Body.applyForce(ball, ball.position, { x: (n - 0.5) * 2 * NOISE_FORCE * ball.mass, y: 0 });
    }
  }

  // Remove balls that have left the canvas.
  function cullBalls() {
    balls = balls.filter((ball) => {
      const { x, y } = ball.position;
      const off = y > H + BALL_RADIUS * 2 || x < -50 || x > W + 50;
      if (off) Matter.Composite.remove(engine.world, ball);
      return !off;
    });
  }

  function drawBalls() {
    p.fill(120, 200, 255);
    p.noStroke();
    for (const ball of balls) p.circle(ball.position.x, ball.position.y, BALL_RADIUS * 2);
  }

  function startDetection() {
    bodyPose.detectStart(video, (results) => {
      poses = results;
      poseCount++;
      poseTime = p.millis();
    });
  }

  p.setup = () => {
    p.createCanvas(W, H);

    engine = Matter.Engine.create({ gravity: { y: GRAVITY } });
    bodyPose = ml5.bodyPose("MoveNet", { flipped: true, modelType: MODEL_TYPE }, () => {
      modelReady = true;
      if (cameraReady) { statusMessage = ""; startDetection(); }
    });

    video = p.createCapture(p.VIDEO, { flipped: true }, () => {
      cameraReady = true;
      statusMessage = modelReady ? "" : "Loading model...";
      if (modelReady) startDetection();
    });
    video.size(W, H);
    video.hide();
  };

  // Smooth the raw pose into `smoothed`:
  // - One Euro filter on position, run once per new detection result (not per drawn frame,
  //   or repeated samples would read as "standing still" and over-smooth movement)
  // - confidence hysteresis so keypoints near the threshold don't flicker on and off
  // - a short hold so a keypoint briefly lost by the model stays where it was
  function updateSmoothedKeypoints(pose) {
    const now = p.millis();
    const isNewResult = poseCount !== lastFilteredCount;
    const dt = (poseTime - lastFilteredTime) / 1000;
    if (isNewResult) {
      lastFilteredCount = poseCount;
      lastFilteredTime = poseTime;
    }

    smoothed.forEach((sk, i) => {
      const raw = pose?.keypoints[i];
      const threshold = sk.visible ? HIDE_CONFIDENCE : SHOW_CONFIDENCE;

      if (raw && raw.confidence > threshold) {
        if (!sk.visible) {
          // Reappearing: restart the filter so it snaps rather than sliding in from the old position
          sk.fx.reset();
          sk.fy.reset();
        }
        if (isNewResult || !sk.visible) {
          sk.x = sk.fx.filter(raw.x, dt);
          sk.y = sk.fy.filter(raw.y, dt);
        }
        sk.visible = true;
        sk.lastSeen = now;
      } else if (now - sk.lastSeen > HOLD_MS) {
        sk.visible = false;
      }
    });
  }

  // ---- Body parts --------------------------------------------------------------

  // Build this frame's body parts from the smoothed keypoints. Each part gets a slot name
  // so it keeps the same Matter collider from frame to frame.
  function buildParts() {
    const kp = (i) => smoothed[i];
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const result = [];

    // Limbs
    LIMB_CONNECTIONS.forEach(([a, b]) => {
      if (kp(a).visible && kp(b).visible) {
        result.push({ slot: `limb${a}-${b}`, type: "capsule", a: kp(a), b: kp(b), r: LIMB_RADIUS });
      }
    });

    // Torso
    const torsoPts = TORSO_KEYPOINTS.map(kp).filter((k) => k.visible).map(({ x, y }) => ({ x, y }));
    const hull = torsoPts.length >= 3 ? convexHull(torsoPts) : [];
    if (hull.length >= 3 && polygonArea(hull) >= MIN_TORSO_AREA) {
      result.push({ slot: "torso", type: "poly", points: hull, r: TORSO_ROUNDING });
    }

    // Head (+ neck joining it to the shoulders so the outline is one shape)
    const face = HEAD_KEYPOINTS.map(kp).filter((k) => k.visible);
    if (face.length > 0) {
      const [earL, earR] = EARS.map(kp);
      const [shL, shR] = [kp(5), kp(6)];
      let c, r;
      if (earL.visible && earR.visible) {
        c = { x: (earL.x + earR.x) / 2, y: (earL.y + earR.y) / 2 };
        r = dist(earL, earR) * HEAD_RADIUS_PER_EAR_GAP;
      } else {
        c = {
          x: face.reduce((sum, k) => sum + k.x, 0) / face.length,
          y: face.reduce((sum, k) => sum + k.y, 0) / face.length,
        };
        r = shL.visible && shR.visible ? dist(shL, shR) * HEAD_RADIUS_PER_SHOULDER_GAP : 40;
      }
      r = Math.min(HEAD_RADIUS_MAX, Math.max(HEAD_RADIUS_MIN, r));
      result.push({ slot: "head", type: "circle", c, r });

      if (shL.visible && shR.visible) {
        const neckBase = { x: (shL.x + shR.x) / 2, y: (shL.y + shR.y) / 2 };
        result.push({ slot: "neck", type: "capsule", a: c, b: neckBase, r: r * NECK_RADIUS_PER_HEAD });
      }
    }

    return result;
  }

  // Point each part's static Matter body at its new shape; remove colliders for parts not seen.
  function updateColliders() {
    const active = new Set();
    for (const part of parts) {
      active.add(part.slot);
      let col = colliders.get(part.slot);
      if (!col) {
        col = { body: Matter.Bodies.rectangle(0, 0, 1, 1, { isStatic: true }), inWorld: false };
        colliders.set(part.slot, col);
      }

      const verts = partColliderPoints(part);
      Matter.Vertices.clockwiseSort(verts);
      Matter.Body.setVertices(col.body, verts);
      Matter.Body.setStatic(col.body, true); // setVertices() recomputes mass; restore infinite static mass
      Matter.Body.setPosition(col.body, Matter.Vertices.centre(verts));

      if (!col.inWorld) { Matter.Composite.add(engine.world, col.body); col.inWorld = true; }
    }
    for (const [slot, col] of colliders) {
      if (!active.has(slot) && col.inWorld) { Matter.Composite.remove(engine.world, col.body); col.inWorld = false; }
    }
  }

  // If the body moves or grows over a ball, put the ball straight back outside the surface
  // instead of leaving the physics solver to slowly push it out (or trap it).
  function ejectBallsFromBody() {
    if (parts.length === 0) return;
    for (const ball of balls) {
      const { x, y } = ball.position;
      const d = bodyDistance(parts, x, y);
      if (d >= 0) continue;
      const n = bodyNormal(parts, x, y);
      Matter.Body.setPosition(ball, {
        x: x + n.x * (-d + BALL_RADIUS + 0.5),
        y: y + n.y * (-d + BALL_RADIUS + 0.5),
      });
      Matter.Body.setVelocity(ball, { x: 0, y: 0 });
    }
  }

  // ---- Drawing -----------------------------------------------------------------

  // Fill with even-odd so gaps enclosed by the body (e.g. hands on hips) stay as holes
  function drawOutline() {
    const ctx = p.drawingContext;
    ctx.beginPath();
    for (const loop of outline) {
      ctx.moveTo(loop[0].x, loop[0].y);
      for (let i = 1; i < loop.length; i++) ctx.lineTo(loop[i].x, loop[i].y);
      ctx.closePath();
    }
    ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
    ctx.fill("evenodd");
    ctx.strokeStyle = "rgba(255, 255, 255, 0.95)";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function drawSkeleton() {
    p.stroke(255, 255, 255, 140);
    p.strokeWeight(1.5);
    for (const [a, b] of LIMB_CONNECTIONS) {
      if (smoothed[a].visible && smoothed[b].visible) p.line(smoothed[a].x, smoothed[a].y, smoothed[b].x, smoothed[b].y);
    }
  }

  function drawJoints() {
    p.fill(57, 255, 20);
    p.noStroke();
    for (const kp of smoothed.slice(FIRST_BODY_KEYPOINT)) {
      if (kp.visible) p.circle(kp.x, kp.y, 8);
    }
  }

  p.keyPressed = () => {
    if (p.key === " ") {
      viewMode = viewMode === "dev" ? "live" : "dev";
      return false; // stop the browser scrolling the page
    }
  };

  function drawStatus() {
    p.fill(255);
    p.noStroke();
    if (statusMessage) {
      p.textAlign(p.CENTER, p.CENTER);
      p.textSize(18);
      p.text(statusMessage, W / 2, H / 2);
    }
    p.textAlign(p.LEFT, p.TOP);
    p.textSize(12);
    p.text("DEV  [space] live view", 8, 8);
  }

  p.draw = () => {
    // Simulation runs the same in both views; only the drawing differs.
    updateSmoothedKeypoints(poses[0] ?? null);
    parts = buildParts();
    updateColliders();
    spawnBalls();
    ejectBallsFromBody();
    applyNoiseDrift();
    // Cap the step so a slow frame doesn't let balls tunnel through the body
    Matter.Engine.update(engine, Math.min(p.deltaTime, 1000 / 60));
    cullBalls();

    // Draw the webcam frame in BOTH views. The <video> element is display:none, and Chrome
    // can stop delivering fresh frames from a hidden video that nothing reads, which leaves
    // the pose model detecting on a stale frame. Drawing it every frame keeps it live.
    p.background(20);
    if (cameraReady) p.image(video, 0, 0, W, H);

    if (viewMode === "live") {
      p.background(0); // cover the webcam: live view shows only the balls
      drawBalls();
      return;
    }

    outline = traceOutline(parts, { cell: OUTLINE_CELL, blend: OUTLINE_BLEND, smoothing: OUTLINE_SMOOTHING });

    drawOutline();
    drawBalls();
    drawSkeleton();
    drawJoints();
    drawStatus();
  };
});
