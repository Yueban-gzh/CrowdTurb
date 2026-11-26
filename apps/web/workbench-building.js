// Project the workbench raster and trajectories into B's display coordinates.
import * as THREE from "three";

export function drawBuildingLabels(ctx, scene, sourceGrid, x, y, cellSize) {
  if (!scene.building) return;
  const {floors, stair} = scene.building;
  const sections = [["1F", floors[0]], ["楼梯", stair], ["2F", floors[1]]];
  const gridHeight = scene.grid.ny * cellSize;
  ctx.save();
  ctx.fillStyle = "#c8dbea";
  ctx.font = "12px sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const [label, section] of sections) {
    const fraction = (section.row + section.rows / 2) / sourceGrid.ny;
    ctx.fillText(label, x - 7, y + (1 - fraction) * gridHeight);
  }
  ctx.restore();
}

export function buildingProjection(scene) {
  if (!scene.building) return null;
  const {floors, stair} = scene.building;
  const {dy} = scene.grid;
  const stairStart = stair.row * dy;
  const stairEnd = (stair.row + stair.rows) * dy;
  const upperHeight = floors[1].height_m;

  function point(x, y, lift = 0) {
    if (y >= stairStart && y <= stairEnd) {
      const fraction = (y - stairStart) / (stairEnd - stairStart);
      return [x, upperHeight * fraction + lift, -THREE.MathUtils.lerp(stair.lower_y_m, stair.upper_y_m, fraction)];
    }
    const floor = y >= floors[1].row * dy ? floors[1] : floors[0];
    return [x, floor.height_m + lift, -(y - floor.row * dy)];
  }

  function structure(root, build) {
    floors.forEach((floor, index) => {
      const group = new THREE.Group();
      group.position.y = floor.height_m;
      const exits = scene.exits.map(exit => ({...exit,
        cells: exit.cells.filter(([, y]) => y >= floor.row && y < floor.row + floor.rows)
          .map(([x, y]) => [x, y - floor.row]),
      })).filter(exit => exit.cells.length);
      const local = {...scene, exits, grid: {...scene.grid, ny: floor.rows},
        walkable: scene.walkable.slice(floor.row, floor.row + floor.rows),
        obstacle: scene.obstacle.slice(floor.row, floor.row + floor.rows)};
      const cells = new Set(exits.flatMap(exit => exit.cells.map(([x, y]) => `${x},${y}`)));
      build(local, group, cells);
      if (index === 1) {
        const plane = group.children[0];
        plane.material.transparent = true;
        plane.material.opacity = 0.33;
        plane.material.depthWrite = false;
      }
      root.add(group);
    });
    const from = point(stair.x_m, stairStart);
    const to = point(stair.x_m, stairEnd);
    const steps = Math.ceil(upperHeight / 0.19);
    const width = stair.right_m - stair.left_m;
    const thickness = 0.16;
    const stepDepth = Math.abs(to[2] - from[2]) / steps;
    const geometry = new THREE.BoxGeometry(width, thickness, stepDepth + 0.025);
    const material = new THREE.MeshStandardMaterial({color: 0xba8050, roughness: 0.81});
    const staircase = new THREE.Group();
    for (let step = 0; step < steps; step++) {
      const ratio = (step + 0.5) / steps;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set((stair.left_m + stair.right_m) / 2, to[1] * ratio - thickness / 2,
        THREE.MathUtils.lerp(from[2], to[2], ratio));
      staircase.add(mesh);
    }
    root.add(staircase);
  }

  function projectHeat(heat) {
    const positions = heat.geometry.getAttribute("position");
    for (let i = 0; i < positions.count; i++) {
      positions.setXYZ(i, ...point(positions.getX(i), -positions.getZ(i), positions.getY(i)));
    }
    positions.needsUpdate = true;
  }

  return {depth: Math.max(...floors.map(floor => floor.rows)) * dy, point, structure, projectHeat};
}
