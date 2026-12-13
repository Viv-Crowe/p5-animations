import p5 from "p5";
import ml5 from "ml5";
import Matter from "matter-js";

new p5((p) => {
  const W = 640;
  const H = 480;
  const BONE_THICKNESS = 8;
  const MIN_CONFIDENCE = 0.5;

  // Rain
  const BALL_RADIUS = 3;
  const MAX_BALLS = 300;        // performance cap
  const SPAWN_PER_FRAME = 1;
  const NOISE_SCALE = 0.005;    // spatial scale of the Perlin drift field
  const NOISE_TIME = 0.0004;    // how fast the drift field changes (per ms)
  const NOISE_FORCE = 0.0005;   // max sideways push per unit mass (gravity is 0.0005 at GRAVITY 0.5)
  const GRAVITY = 0.3;          // Matter default is 1

  // MoveNet keypoints 0-4 are the face (nose, eyes, ears); only body keypoints are used.
  const FIRST_BODY_KEYPOINT = 5;
  const SKELETON_CONNECTIONS = [
    // torso
    [5,6],[5,11],[6,12],[11,12],
    // arms
    [5,7],[7,9],[6,8],[8,10],
    // legs
    [11,13],[13,15],[12,14],[14,16],
  ];

  let video;
  let bodyPose;
  let poses = [];
  let cameraReady = false;
  let modelReady = false;
  let statusMessage = "Requesting camera access...";

  let engine;
  // One static Matter body per skeleton connection, moved each frame to follow the pose.
  // { body, length, inWorld }
  let bones = [];
  let balls = [];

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
    bodyPose.detectStart(video, (results) => { poses = results; });
  }

  p.setup = () => {
    p.createCanvas(W, H);

    engine = Matter.Engine.create({ gravity: { y: GRAVITY } });
    bones = SKELETON_CONNECTIONS.map(() => ({
      body: Matter.Bodies.rectangle(0, 0, 1, BONE_THICKNESS, { isStatic: true }),
      length: 1,
      inWorld: false,
    }));

    bodyPose = ml5.bodyPose("MoveNet", { flipped: true }, () => {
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

  // Move, rotate and stretch each bone body to match the current pose.
  // Bones whose keypoints aren't confident are taken out of the world.
  function updateBones(pose) {
    SKELETON_CONNECTIONS.forEach(([a, b], i) => {
      const bone = bones[i];
      const kpA = pose?.keypoints[a];
      const kpB = pose?.keypoints[b];
      const visible = kpA && kpB &&
        kpA.confidence > MIN_CONFIDENCE && kpB.confidence > MIN_CONFIDENCE;

      if (!visible) {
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

  function drawJoints(pose) {
    if (!pose) return;
    p.fill(57, 255, 20);
    p.noStroke();
    for (const kp of pose.keypoints.slice(FIRST_BODY_KEYPOINT)) {
      if (kp.confidence > MIN_CONFIDENCE) p.circle(kp.x, kp.y, 12);
    }
  }

  p.draw = () => {
    p.background(20);
    if (cameraReady) p.image(video, 0, 0, W, H);

    const pose = poses[0] ?? null;
    updateBones(pose);
    spawnBalls();
    applyNoiseDrift();
    // Cap the step so a slow frame doesn't let balls tunnel through bones
    Matter.Engine.update(engine, Math.min(p.deltaTime, 1000 / 60));
    cullBalls();

    drawBalls();
    drawBones();
    drawJoints(pose);

    if (statusMessage) {
      p.fill(255);
      p.noStroke();
      p.textAlign(p.CENTER, p.CENTER);
      p.textSize(18);
      p.text(statusMessage, W / 2, H / 2);
    }
  };
});
