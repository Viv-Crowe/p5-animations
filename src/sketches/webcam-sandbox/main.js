import p5 from "p5";
import ml5 from "ml5";
import Matter from "matter-js";

new p5((p) => {
  const W = 640;
  const H = 480;
  const BONE_THICKNESS = 8;
  const MIN_CONFIDENCE = 0.5;

  const SKELETON_CONNECTIONS = [
    [0,1],[0,2],[1,3],[2,4],[5,6],[5,7],[7,9],[6,8],[8,10],
    [5,11],[6,12],[11,12],[11,13],[13,15],[12,14],[14,16],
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

  function startDetection() {
    bodyPose.detectStart(video, (results) => { poses = results; });
  }

  p.setup = () => {
    p.createCanvas(W, H);

    engine = Matter.Engine.create();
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
    for (const kp of pose.keypoints) {
      if (kp.confidence > MIN_CONFIDENCE) p.circle(kp.x, kp.y, 12);
    }
  }

  p.draw = () => {
    p.background(20);
    if (cameraReady) p.image(video, 0, 0, W, H);

    const pose = poses[0] ?? null;
    updateBones(pose);
    Matter.Engine.update(engine, p.deltaTime);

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
