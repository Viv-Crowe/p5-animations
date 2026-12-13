import p5 from "p5";
import ml5 from "ml5";
import Matter from "matter-js";
import { OneEuroFilter } from "./oneEuroFilter.js";

new p5((p) => {
  const W = 640;
  const H = 480;
  const BONE_THICKNESS = 8;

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

  // MoveNet keypoints 0-4 are the face (nose, eyes, ears); only body keypoints are used.
  const FIRST_BODY_KEYPOINT = 5;
  // Torso is one solid convex polygon (shoulders + hips) rather than four bones,
  // so there's no hollow inside for balls to get trapped in.
  const TORSO_KEYPOINTS = [5, 6, 12, 11];
  const MIN_TORSO_AREA = 100;   // px². Smaller (e.g. side-on, collapsed) torsos are dropped
  // Head is a solid circle centred on the visible face keypoints (nose, eyes, ears)
  const HEAD_KEYPOINTS = [0, 1, 2, 3, 4];
  const EARS = [3, 4];
  const HEAD_RADIUS_PER_EAR_GAP = 0.75;      // radius as a fraction of ear-to-ear distance
  const HEAD_RADIUS_PER_SHOULDER_GAP = 0.35; // fallback when both ears aren't visible
  const HEAD_RADIUS_MIN = 10;
  const HEAD_RADIUS_MAX = 150;
  // Arm and leg bones
  const SKELETON_CONNECTIONS = [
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
  // One static Matter body per skeleton connection, moved each frame to follow the pose.
  // { body, length, inWorld }
  let bones = [];
  let balls = [];
  // Solid torso body; its vertices are rebuilt every frame from the smoothed keypoints
  let torso = { body: null, inWorld: false };
  // Solid head circle; moved and rescaled every frame
  let head = { body: null, radius: 50, inWorld: false };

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
    bones = SKELETON_CONNECTIONS.map(() => ({
      body: Matter.Bodies.rectangle(0, 0, 1, BONE_THICKNESS, { isStatic: true }),
      length: 1,
      inWorld: false,
    }));
    torso.body = Matter.Bodies.rectangle(0, 0, 1, 1, { isStatic: true });
    // Created at radius 50 so Matter gives it its full 25 sides; it is rescaled every frame
    head.body = Matter.Bodies.circle(0, 0, 50, { isStatic: true });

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

  // Move, rotate and stretch each bone body to match the smoothed pose.
  // Bones whose keypoints aren't visible are taken out of the world.
  function updateBones() {
    SKELETON_CONNECTIONS.forEach(([a, b], i) => {
      const bone = bones[i];
      const kpA = smoothed[a];
      const kpB = smoothed[b];

      if (!kpA.visible || !kpB.visible) {
        if (bone.inWorld) { Matter.Composite.remove(engine.world, bone.body); bone.inWorld = false; }
        return;
      }

      const len = Math.max(1, Math.hypot(kpB.x - kpA.x, kpB.y - kpA.y));
      const angle = Math.atan2(kpB.y - kpA.y, kpB.x - kpA.x);

      // Scale along the bone's own axis: unrotate, stretch, rotate back.
      Matter.Body.setAngle(bone.body, 0);
      Matter.Body.scale(bone.body, len / bone.length, 1);
      Matter.Body.setStatic(bone.body, true); // scale() recomputes mass; restore infinite static mass
      bone.length = len;
      Matter.Body.setAngle(bone.body, angle);
      Matter.Body.setPosition(bone.body, { x: (kpA.x + kpB.x) / 2, y: (kpA.y + kpB.y) / 2 });

      if (!bone.inWorld) { Matter.Composite.add(engine.world, bone.body); bone.inWorld = true; }
    });
  }

  // Rebuild the torso polygon from whichever shoulder/hip keypoints are visible.
  // Taking the convex hull keeps it a valid convex shape in any orientation
  // (upside down, side-on, or left/right swapped), which Matter needs for collisions.
  function updateTorso() {
    const points = TORSO_KEYPOINTS
      .map((i) => smoothed[i])
      .filter((kp) => kp.visible)
      .map(({ x, y }) => ({ x, y }));

    const hull = points.length >= 3 ? Matter.Vertices.hull(points) : null;
    if (!hull || hull.length < 3 || Matter.Vertices.area(hull) < MIN_TORSO_AREA) {
      if (torso.inWorld) { Matter.Composite.remove(engine.world, torso.body); torso.inWorld = false; }
      return;
    }

    Matter.Vertices.clockwiseSort(hull);
    Matter.Body.setVertices(torso.body, hull);
    Matter.Body.setStatic(torso.body, true); // setVertices() recomputes mass; restore infinite static mass
    Matter.Body.setPosition(torso.body, Matter.Vertices.centre(hull));

    if (!torso.inWorld) { Matter.Composite.add(engine.world, torso.body); torso.inWorld = true; }

    ejectBallsFromTorso();
  }

  // If the torso moves or grows over a ball, put the ball straight back outside the nearest edge
  // instead of leaving the physics solver to slowly push it out.
  function ejectBallsFromTorso() {
    const verts = torso.body.vertices;
    const centre = torso.body.position;
    for (const ball of balls) {
      if (!Matter.Vertices.contains(verts, ball.position)) continue;

      // Nearest point on the polygon's boundary
      let best = null;
      for (let i = 0; i < verts.length; i++) {
        const a = verts[i];
        const b = verts[(i + 1) % verts.length];
        const abx = b.x - a.x, aby = b.y - a.y;
        const t = Math.max(0, Math.min(1,
          ((ball.position.x - a.x) * abx + (ball.position.y - a.y) * aby) / (abx * abx + aby * aby)));
        const q = { x: a.x + abx * t, y: a.y + aby * t };
        const d = Math.hypot(ball.position.x - q.x, ball.position.y - q.y);
        if (!best || d < best.d) best = { q, d };
      }

      // Push outward: away from the ball's centre, or away from the torso centre if they coincide
      let dx = best.q.x - ball.position.x, dy = best.q.y - ball.position.y;
      if (best.d < 1e-6) { dx = best.q.x - centre.x; dy = best.q.y - centre.y; }
      const len = Math.hypot(dx, dy) || 1;
      Matter.Body.setPosition(ball, {
        x: best.q.x + (dx / len) * (BALL_RADIUS + 0.5),
        y: best.q.y + (dy / len) * (BALL_RADIUS + 0.5),
      });
      Matter.Body.setVelocity(ball, { x: 0, y: 0 });
    }
  }

  // Place the head circle on the visible face keypoints. Size comes from the ear gap,
  // falling back to shoulder width (e.g. when side-on and one ear is hidden).
  function updateHead() {
    const face = HEAD_KEYPOINTS.map((i) => smoothed[i]).filter((kp) => kp.visible);
    if (face.length === 0) {
      if (head.inWorld) { Matter.Composite.remove(engine.world, head.body); head.inWorld = false; }
      return;
    }

    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const [earL, earR] = EARS.map((i) => smoothed[i]);
    const [shL, shR] = [smoothed[5], smoothed[6]];

    let centre, radius;
    if (earL.visible && earR.visible) {
      centre = { x: (earL.x + earR.x) / 2, y: (earL.y + earR.y) / 2 };
      radius = dist(earL, earR) * HEAD_RADIUS_PER_EAR_GAP;
    } else {
      centre = {
        x: face.reduce((sum, kp) => sum + kp.x, 0) / face.length,
        y: face.reduce((sum, kp) => sum + kp.y, 0) / face.length,
      };
      radius = shL.visible && shR.visible ? dist(shL, shR) * HEAD_RADIUS_PER_SHOULDER_GAP : 40;
    }
    radius = Math.min(HEAD_RADIUS_MAX, Math.max(HEAD_RADIUS_MIN, radius));

    Matter.Body.scale(head.body, radius / head.radius, radius / head.radius);
    Matter.Body.setStatic(head.body, true); // scale() recomputes mass; restore infinite static mass
    head.radius = radius;
    Matter.Body.setPosition(head.body, centre);

    if (!head.inWorld) { Matter.Composite.add(engine.world, head.body); head.inWorld = true; }

    // Same idea as the torso: pop out any ball the head moves or grows over
    for (const ball of balls) {
      const dx = ball.position.x - centre.x;
      const dy = ball.position.y - centre.y;
      const d = Math.hypot(dx, dy);
      if (d >= radius) continue;
      const nx = d > 1e-6 ? dx / d : 0;
      const ny = d > 1e-6 ? dy / d : -1; // dead centre: pop out the top
      Matter.Body.setPosition(ball, {
        x: centre.x + nx * (radius + BALL_RADIUS + 0.5),
        y: centre.y + ny * (radius + BALL_RADIUS + 0.5),
      });
      Matter.Body.setVelocity(ball, { x: 0, y: 0 });
    }
  }

  function drawHead() {
    if (!head.inWorld) return;
    p.fill(255);
    p.noStroke();
    p.circle(head.body.position.x, head.body.position.y, head.radius * 2);
  }

  function drawTorso() {
    if (!torso.inWorld) return;
    p.fill(255);
    p.noStroke();
    p.beginShape();
    for (const v of torso.body.vertices) p.vertex(v.x, v.y);
    p.endShape(p.CLOSE);
  }

  function drawBones() {
    p.fill(255);
    p.noStroke();
    for (const bone of bones) {
      if (!bone.inWorld) continue;
      p.beginShape();
      for (const v of bone.body.vertices) p.vertex(v.x, v.y);
      p.endShape(p.CLOSE);
    }
  }

  function drawJoints() {
    p.fill(57, 255, 20);
    p.noStroke();
    for (const kp of smoothed.slice(FIRST_BODY_KEYPOINT)) {
      if (kp.visible) p.circle(kp.x, kp.y, 12);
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
    updateBones();
    spawnBalls();
    updateTorso();
    updateHead();
    applyNoiseDrift();
    // Cap the step so a slow frame doesn't let balls tunnel through bones
    Matter.Engine.update(engine, Math.min(p.deltaTime, 1000 / 60));
    cullBalls();

    if (viewMode === "live") {
      p.background(0);
      drawBalls();
      return;
    }

    p.background(20);
    if (cameraReady) p.image(video, 0, 0, W, H);
    drawBalls();
    drawTorso();
    drawHead();
    drawBones();
    drawJoints();
    drawStatus();
  };
});
