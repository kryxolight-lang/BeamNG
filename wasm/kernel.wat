;; ---------------------------------------------------------------------------
;; BeamNG-Web :: soft-body / rigid-body hot-loop kernel
;;
;; Hand written WebAssembly text (WAT) compiled to .wasm by scripts/build-wasm.mjs
;; (wabt).  Every hot loop in this file is SIMD (v128, 4 x f32 lanes).
;;
;; Data layout conventions
;;   * "node block"  : SoA float32, [ x(n) | y(n) | z(n) ]  (base + 0, +n, +2n)
;;   * "mesh block"  : AoS float32, [ x,y,z ] per vertex      (stride 12 bytes)
;;   * "beam block"  : SoA float32, 15 planes of n beams
;;                     0 p1x 1 p1y 2 p1z 3 p2x 4 p2y 5 p2z
;;                     6 v1x 7 v1y 8 v1z 9 v2x 10 v2y 11 v2z
;;                     12 restLen 13 stiffness 14 damping
;; ---------------------------------------------------------------------------

(module
  ;; 16 pages = 1 MiB initial, grown from JS as needed
  (memory (export "memory") 16)

  ;; -------------------------------------------------------------------------
  ;; transformNodes : world = quatRotate(rest + plastic + deform) + translation
  ;;   n       node count (multiple of 4 - the worker pads)
  ;;   rest    node block base (SoA)
  ;;   plastic node block base (SoA)
  ;;   deform  node block base (SoA)
  ;;   out     node block base (SoA) - world space positions
  ;; -------------------------------------------------------------------------
  (func (export "transformNodes")
    (param $n i32) (param $rest i32) (param $plastic i32) (param $deform i32) (param $out i32)
    (param $qx f32) (param $qy f32) (param $qz f32) (param $qw f32)
    (param $tx f32) (param $ty f32) (param $tz f32)
    (local $i i32)
    (local $rx i32) (local $ry i32) (local $rz i32)
    (local $px i32) (local $py i32) (local $pz i32)
    (local $dx i32) (local $dy i32) (local $dz i32)
    (local $ox i32) (local $oy i32) (local $oz i32)
    (local $vx v128) (local $vy v128) (local $vz v128)
    (local $ax v128) (local $ay v128) (local $az v128)
    (local $bx v128) (local $by v128) (local $bz v128)
    (local $ux v128) (local $uy v128) (local $uz v128)
    (local $off i32)

    (local.set $rx (local.get $rest))
    (local.set $ry (i32.add (local.get $rest) (i32.mul (local.get $n) (i32.const 4))))
    (local.set $rz (i32.add (local.get $rest) (i32.mul (local.get $n) (i32.const 8))))
    (local.set $px (local.get $plastic))
    (local.set $py (i32.add (local.get $plastic) (i32.mul (local.get $n) (i32.const 4))))
    (local.set $pz (i32.add (local.get $plastic) (i32.mul (local.get $n) (i32.const 8))))
    (local.set $dx (local.get $deform))
    (local.set $dy (i32.add (local.get $deform) (i32.mul (local.get $n) (i32.const 4))))
    (local.set $dz (i32.add (local.get $deform) (i32.mul (local.get $n) (i32.const 8))))
    (local.set $ox (local.get $out))
    (local.set $oy (i32.add (local.get $out) (i32.mul (local.get $n) (i32.const 4))))
    (local.set $oz (i32.add (local.get $out) (i32.mul (local.get $n) (i32.const 8))))

    (local.set $ux (f32x4.splat (local.get $qx)))
    (local.set $uy (f32x4.splat (local.get $qy)))
    (local.set $uz (f32x4.splat (local.get $qz)))

    (local.set $i (i32.const 0))
    (block $done (loop $lp
      (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
      (local.set $off (i32.mul (local.get $i) (i32.const 4)))

      (local.set $vx
        (f32x4.add
          (f32x4.add
            (v128.load (i32.add (local.get $rx) (local.get $off)))
            (v128.load (i32.add (local.get $px) (local.get $off))))
          (v128.load (i32.add (local.get $dx) (local.get $off)))))
      (local.set $vy
        (f32x4.add
          (f32x4.add
            (v128.load (i32.add (local.get $ry) (local.get $off)))
            (v128.load (i32.add (local.get $py) (local.get $off))))
          (v128.load (i32.add (local.get $dy) (local.get $off)))))
      (local.set $vz
        (f32x4.add
          (f32x4.add
            (v128.load (i32.add (local.get $rz) (local.get $off)))
            (v128.load (i32.add (local.get $pz) (local.get $off))))
          (v128.load (i32.add (local.get $dz) (local.get $off)))))

      ;; t = 2 * (u x v)
      (local.set $ax
        (f32x4.mul (f32x4.splat (f32.const 2))
          (f32x4.sub
            (f32x4.mul (local.get $uy) (local.get $vz))
            (f32x4.mul (local.get $uz) (local.get $vy)))))
      (local.set $ay
        (f32x4.mul (f32x4.splat (f32.const 2))
          (f32x4.sub
            (f32x4.mul (local.get $uz) (local.get $vx))
            (f32x4.mul (local.get $ux) (local.get $vz)))))
      (local.set $az
        (f32x4.mul (f32x4.splat (f32.const 2))
          (f32x4.sub
            (f32x4.mul (local.get $ux) (local.get $vy))
            (f32x4.mul (local.get $uy) (local.get $vx)))))

      ;; b = u x t
      (local.set $bx
        (f32x4.sub
          (f32x4.mul (local.get $uy) (local.get $az))
          (f32x4.mul (local.get $uz) (local.get $ay))))
      (local.set $by
        (f32x4.sub
          (f32x4.mul (local.get $uz) (local.get $ax))
          (f32x4.mul (local.get $ux) (local.get $az))))
      (local.set $bz
        (f32x4.sub
          (f32x4.mul (local.get $ux) (local.get $ay))
          (f32x4.mul (local.get $uy) (local.get $ax))))

      ;; out = v + qw*t + b + translation
      (v128.store (i32.add (local.get $ox) (local.get $off))
        (f32x4.add
          (f32x4.add
            (f32x4.add (local.get $vx)
              (f32x4.mul (f32x4.splat (local.get $qw)) (local.get $ax)))
            (local.get $bx))
          (f32x4.splat (local.get $tx))))
      (v128.store (i32.add (local.get $oy) (local.get $off))
        (f32x4.add
          (f32x4.add
            (f32x4.add (local.get $vy)
              (f32x4.mul (f32x4.splat (local.get $qw)) (local.get $ay)))
            (local.get $by))
          (f32x4.splat (local.get $ty))))
      (v128.store (i32.add (local.get $oz) (local.get $off))
        (f32x4.add
          (f32x4.add
            (f32x4.add (local.get $vz)
              (f32x4.mul (f32x4.splat (local.get $qw)) (local.get $az)))
            (local.get $bz))
          (f32x4.splat (local.get $tz))))

      (local.set $i (i32.add (local.get $i) (i32.const 4)))
      (br $lp)))
  )

  ;; -------------------------------------------------------------------------
  ;; beamForces : spring/damper force for every beam (SIMD over 4 beams)
  ;;   nb     beam count (multiple of 4)
  ;;   beams  beam block base (15 planes)
  ;;   out    beam force block base (4 planes: fx, fy, fz, |f|)
  ;; -------------------------------------------------------------------------
  (func (export "beamForces")
    (param $nb i32) (param $beams i32) (param $out i32)
    (local $i i32) (local $off i32)
    (local $dx v128) (local $dy v128) (local $dz v128)
    (local $len v128) (local $inv v128)
    (local $nx v128) (local $ny v128) (local $nz v128)
    (local $dvx v128) (local $dvy v128) (local $dvz v128)
    (local $dv v128) (local $f v128)
    (local $p1x i32) (local $p1y i32) (local $p1z i32)
    (local $p2x i32) (local $p2y i32) (local $p2z i32)
    (local $v1x i32) (local $v1y i32) (local $v1z i32)
    (local $v2x i32) (local $v2y i32) (local $v2z i32)
    (local $lr i32) (local $lk i32) (local $lc i32)

    (local.set $p1x (local.get $beams))
    (local.set $p1y (i32.add (local.get $beams) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $p1z (i32.add (local.get $p1y) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $p2x (i32.add (local.get $p1z) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $p2y (i32.add (local.get $p2x) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $p2z (i32.add (local.get $p2y) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $v1x (i32.add (local.get $p2z) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $v1y (i32.add (local.get $v1x) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $v1z (i32.add (local.get $v1y) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $v2x (i32.add (local.get $v1z) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $v2y (i32.add (local.get $v2x) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $v2z (i32.add (local.get $v2y) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $lr  (i32.add (local.get $v2z) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $lk  (i32.add (local.get $lr)  (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $lc  (i32.add (local.get $lk)  (i32.mul (local.get $nb) (i32.const 4))))

    (local.set $i (i32.const 0))
    (block $done (loop $lp
      (br_if $done (i32.ge_u (local.get $i) (local.get $nb)))
      (local.set $off (i32.mul (local.get $i) (i32.const 4)))

      (local.set $dx (f32x4.sub
        (v128.load (i32.add (local.get $p2x) (local.get $off)))
        (v128.load (i32.add (local.get $p1x) (local.get $off)))))
      (local.set $dy (f32x4.sub
        (v128.load (i32.add (local.get $p2y) (local.get $off)))
        (v128.load (i32.add (local.get $p1y) (local.get $off)))))
      (local.set $dz (f32x4.sub
        (v128.load (i32.add (local.get $p2z) (local.get $off)))
        (v128.load (i32.add (local.get $p1z) (local.get $off)))))

      (local.set $len (f32x4.sqrt (f32x4.add
        (f32x4.add
          (f32x4.mul (local.get $dx) (local.get $dx))
          (f32x4.mul (local.get $dy) (local.get $dy)))
        (f32x4.mul (local.get $dz) (local.get $dz)))))
      ;; guard against zero length
      (local.set $len (f32x4.max (local.get $len) (f32x4.splat (f32.const 0.0001))))
      (local.set $inv (f32x4.div (f32x4.splat (f32.const 1)) (local.get $len)))
      (local.set $nx (f32x4.mul (local.get $dx) (local.get $inv)))
      (local.set $ny (f32x4.mul (local.get $dy) (local.get $inv)))
      (local.set $nz (f32x4.mul (local.get $dz) (local.get $inv)))

      (local.set $dvx (f32x4.sub
        (v128.load (i32.add (local.get $v2x) (local.get $off)))
        (v128.load (i32.add (local.get $v1x) (local.get $off)))))
      (local.set $dvy (f32x4.sub
        (v128.load (i32.add (local.get $v2y) (local.get $off)))
        (v128.load (i32.add (local.get $v1y) (local.get $off)))))
      (local.set $dvz (f32x4.sub
        (v128.load (i32.add (local.get $v2z) (local.get $off)))
        (v128.load (i32.add (local.get $v1z) (local.get $off)))))
      (local.set $dv (f32x4.add
        (f32x4.add
          (f32x4.mul (local.get $dvx) (local.get $nx))
          (f32x4.mul (local.get $dvy) (local.get $ny)))
        (f32x4.mul (local.get $dvz) (local.get $nz))))

      ;; f = k * (len - restLen) + c * dv
      (local.set $f (f32x4.add
        (f32x4.mul
          (v128.load (i32.add (local.get $lk) (local.get $off)))
          (f32x4.sub (local.get $len) (v128.load (i32.add (local.get $lr) (local.get $off)))))
        (f32x4.mul
          (v128.load (i32.add (local.get $lc) (local.get $off)))
          (local.get $dv))))

      (v128.store (i32.add (local.get $out) (local.get $off))
        (f32x4.mul (local.get $nx) (local.get $f)))
      (v128.store (i32.add (i32.add (local.get $out) (i32.mul (local.get $nb) (i32.const 4))) (local.get $off))
        (f32x4.mul (local.get $ny) (local.get $f)))
      (v128.store (i32.add (i32.add (local.get $out) (i32.mul (local.get $nb) (i32.const 8))) (local.get $off))
        (f32x4.mul (local.get $nz) (local.get $f)))
      (v128.store (i32.add (i32.add (local.get $out) (i32.mul (local.get $nb) (i32.const 12))) (local.get $off))
        (f32x4.abs (local.get $f)))

      (local.set $i (i32.add (local.get $i) (i32.const 4)))
      (br $lp)))
  )

  ;; -------------------------------------------------------------------------
  ;; accumulateForces : scatter beam forces into per node force accumulators
  ;;   nb     beam count
  ;;   i1     i32[n] first node index of each beam
  ;;   i2     i32[n] second node index of each beam
  ;;   bf     beam force block base (fx, fy, fz planes)
  ;;   nf     node force block base (SoA x,y,z) - zeroed by the caller
  ;; -------------------------------------------------------------------------
  (func (export "accumulateForces")
    (param $nb i32) (param $i1 i32) (param $i2 i32) (param $bf i32) (param $nf i32) (param $nc i32)
    (local $i i32) (local $a i32) (local $b i32)
    (local $fx i32) (local $fy i32) (local $fz i32)
    (local $nx i32) (local $ny i32) (local $nz i32)
    (local $off i32)

    (local.set $fx (local.get $bf))
    (local.set $fy (i32.add (local.get $bf) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $fz (i32.add (local.get $fy) (i32.mul (local.get $nb) (i32.const 4))))
    (local.set $nx (local.get $nf))
    (local.set $ny (i32.add (local.get $nf) (i32.mul (local.get $nc) (i32.const 4))))
    (local.set $nz (i32.add (local.get $nf) (i32.mul (local.get $nc) (i32.const 8))))

    (local.set $i (i32.const 0))
    (block $done (loop $lp
      (br_if $done (i32.ge_u (local.get $i) (local.get $nb)))
      (local.set $a (i32.load (i32.add (local.get $i1) (i32.mul (local.get $i) (i32.const 4)))))
      (local.set $b (i32.load (i32.add (local.get $i2) (i32.mul (local.get $i) (i32.const 4)))))
      (local.set $off (i32.mul (local.get $i) (i32.const 4)))

      ;; The beam force vector f = (k * (len - rest) + c * dv) * n points from
      ;; node a towards node b.  For a stretched beam that vector must pull the
      ;; two nodes together, so node a receives +f and node b receives -f.
      (f32.store (i32.add (local.get $nx) (i32.mul (local.get $a) (i32.const 4)))
        (f32.add
          (f32.load (i32.add (local.get $nx) (i32.mul (local.get $a) (i32.const 4))))
          (f32.load (i32.add (local.get $fx) (local.get $off)))))
      (f32.store (i32.add (local.get $ny) (i32.mul (local.get $a) (i32.const 4)))
        (f32.add
          (f32.load (i32.add (local.get $ny) (i32.mul (local.get $a) (i32.const 4))))
          (f32.load (i32.add (local.get $fy) (local.get $off)))))
      (f32.store (i32.add (local.get $nz) (i32.mul (local.get $a) (i32.const 4)))
        (f32.add
          (f32.load (i32.add (local.get $nz) (i32.mul (local.get $a) (i32.const 4))))
          (f32.load (i32.add (local.get $fz) (local.get $off)))))

      (f32.store (i32.add (local.get $nx) (i32.mul (local.get $b) (i32.const 4)))
        (f32.sub
          (f32.load (i32.add (local.get $nx) (i32.mul (local.get $b) (i32.const 4))))
          (f32.load (i32.add (local.get $fx) (local.get $off)))))
      (f32.store (i32.add (local.get $ny) (i32.mul (local.get $b) (i32.const 4)))
        (f32.sub
          (f32.load (i32.add (local.get $ny) (i32.mul (local.get $b) (i32.const 4))))
          (f32.load (i32.add (local.get $fy) (local.get $off)))))
      (f32.store (i32.add (local.get $nz) (i32.mul (local.get $b) (i32.const 4)))
        (f32.sub
          (f32.load (i32.add (local.get $nz) (i32.mul (local.get $b) (i32.const 4))))
          (f32.load (i32.add (local.get $fz) (local.get $off)))))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $lp)))
  )

  ;; -------------------------------------------------------------------------
  ;; integrateDeform : semi implicit euler on the soft body deformation
  ;;   n       node count
  ;;   deform  node block (SoA) - positions, mutated
  ;;   vel     node block (SoA) - velocities, mutated
  ;;   force   node block (SoA) - accumulated forces
  ;;   invMass node block (SoA) - 1/mass per node
  ;;   dt      timestep
  ;;   damp    velocity damping factor
  ;; -------------------------------------------------------------------------
  (func (export "integrateDeform")
    (param $n i32) (param $deform i32) (param $vel i32) (param $force i32) (param $invMass i32)
    (param $dt f32) (param $damp f32)
    (local $i i32) (local $off i32)
    (local $dx i32) (local $dy i32) (local $dz i32)
    (local $vx i32) (local $vy i32) (local $vz i32)
    (local $fx i32) (local $fy i32) (local $fz i32)
    (local $mx i32) (local $my i32) (local $mz i32)

    (local.set $dx (local.get $deform))
    (local.set $dy (i32.add (local.get $deform) (i32.mul (local.get $n) (i32.const 4))))
    (local.set $dz (i32.add (local.get $deform) (i32.mul (local.get $n) (i32.const 8))))
    (local.set $vx (local.get $vel))
    (local.set $vy (i32.add (local.get $vel) (i32.mul (local.get $n) (i32.const 4))))
    (local.set $vz (i32.add (local.get $vel) (i32.mul (local.get $n) (i32.const 8))))
    (local.set $fx (local.get $force))
    (local.set $fy (i32.add (local.get $force) (i32.mul (local.get $n) (i32.const 4))))
    (local.set $fz (i32.add (local.get $force) (i32.mul (local.get $n) (i32.const 8))))
    ;; the node mass is isotropic - a single plane is enough
    (local.set $mx (local.get $invMass))
    (local.set $my (local.get $mx))
    (local.set $mz (local.get $mx))

    (local.set $i (i32.const 0))
    (block $done (loop $lp
      (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
      (local.set $off (i32.mul (local.get $i) (i32.const 4)))

      ;; v += f * invMass * dt ; v *= damp
      (v128.store (i32.add (local.get $vx) (local.get $off))
        (f32x4.mul
          (f32x4.add
            (v128.load (i32.add (local.get $vx) (local.get $off)))
            (f32x4.mul
              (f32x4.mul (v128.load (i32.add (local.get $fx) (local.get $off))) (v128.load (i32.add (local.get $mx) (local.get $off))))
              (f32x4.splat (local.get $dt))))
          (f32x4.splat (local.get $damp))))
      (v128.store (i32.add (local.get $vy) (local.get $off))
        (f32x4.mul
          (f32x4.add
            (v128.load (i32.add (local.get $vy) (local.get $off)))
            (f32x4.mul
              (f32x4.mul (v128.load (i32.add (local.get $fy) (local.get $off))) (v128.load (i32.add (local.get $my) (local.get $off))))
              (f32x4.splat (local.get $dt))))
          (f32x4.splat (local.get $damp))))
      (v128.store (i32.add (local.get $vz) (local.get $off))
        (f32x4.mul
          (f32x4.add
            (v128.load (i32.add (local.get $vz) (local.get $off)))
            (f32x4.mul
              (f32x4.mul (v128.load (i32.add (local.get $fz) (local.get $off))) (v128.load (i32.add (local.get $mz) (local.get $off))))
              (f32x4.splat (local.get $dt))))
          (f32x4.splat (local.get $damp))))

      ;; x += v * dt
      (v128.store (i32.add (local.get $dx) (local.get $off))
        (f32x4.add
          (v128.load (i32.add (local.get $dx) (local.get $off)))
          (f32x4.mul (v128.load (i32.add (local.get $vx) (local.get $off))) (f32x4.splat (local.get $dt)))))
      (v128.store (i32.add (local.get $dy) (local.get $off))
        (f32x4.add
          (v128.load (i32.add (local.get $dy) (local.get $off)))
          (f32x4.mul (v128.load (i32.add (local.get $vy) (local.get $off))) (f32x4.splat (local.get $dt)))))
      (v128.store (i32.add (local.get $dz) (local.get $off))
        (f32x4.add
          (v128.load (i32.add (local.get $dz) (local.get $off)))
          (f32x4.mul (v128.load (i32.add (local.get $vz) (local.get $off))) (f32x4.splat (local.get $dt)))))

      (local.set $i (i32.add (local.get $i) (i32.const 4)))
      (br $lp)))
  )

  ;; -------------------------------------------------------------------------
  ;; skinMesh : linear blend skinning of the body mesh
  ;;   vcount   vertex count
  ;;   src      source positions (AoS xyz) - rest pose
  ;;   idxAttr  i32x4 per vertex node indices
  ;;   wAttr    f32x4 per vertex node weights
  ;;   dst      destination positions (AoS xyz)
  ;;   nodePos  node block (SoA x,y,z) deformed local positions
  ;;   nodeRest node block (SoA x,y,z) rest positions of the same nodes
  ;;   n        node count
  ;;
  ;; The classic linear blend formula is
  ;;     p' = sum_i w_i * (p + (node_i - nodeRest_i))
  ;;         = p + sum_i w_i * (node_i - nodeRest_i)
  ;; so the rest pose of the vertex is preserved and only the node
  ;; displacement is applied.  The rest node positions are therefore
  ;; required - without them the mesh would collapse onto the lattice.
  ;; -------------------------------------------------------------------------
  (func (export "skinMesh")
    (param $vcount i32) (param $src i32) (param $idxAttr i32) (param $wAttr i32)
    (param $dst i32) (param $nodePos i32) (param $nodeRest i32) (param $n i32)
    (local $i i32) (local $vi i32) (local $vo i32) (local $k i32)
    (local $jx i32) (local $w f32)
    (local $px f32) (local $py f32) (local $pz f32)
    (local $wsum f32)
    (local $nx i32) (local $ny i32) (local $nz i32)
    (local $rx i32) (local $ry i32) (local $rz i32)
    (local $ib i32) (local $wb i32)

    (local.set $nx (local.get $nodePos))
    (local.set $ny (i32.add (local.get $nodePos) (i32.mul (local.get $n) (i32.const 4))))
    (local.set $nz (i32.add (local.get $nodePos) (i32.mul (local.get $n) (i32.const 8))))
    (local.set $rx (local.get $nodeRest))
    (local.set $ry (i32.add (local.get $nodeRest) (i32.mul (local.get $n) (i32.const 4))))
    (local.set $rz (i32.add (local.get $nodeRest) (i32.mul (local.get $n) (i32.const 8))))

    (local.set $i (i32.const 0))
    (block $done (loop $lp
      (br_if $done (i32.ge_u (local.get $i) (local.get $vcount)))
      (local.set $vi (i32.mul (local.get $i) (i32.const 16)))
      (local.set $vo (i32.mul (local.get $i) (i32.const 12)))
      (local.set $ib (i32.add (local.get $idxAttr) (local.get $vi)))
      (local.set $wb (i32.add (local.get $wAttr) (local.get $vi)))

      (local.set $px (f32.const 0))
      (local.set $py (f32.const 0))
      (local.set $pz (f32.const 0))
      (local.set $wsum (f32.const 0))

      (local.set $k (i32.const 0))
      (block $kd (loop $kl
        (br_if $kd (i32.ge_u (local.get $k) (i32.const 4)))
        (local.set $jx (i32.load (i32.add (local.get $ib) (i32.mul (local.get $k) (i32.const 4)))))
        (local.set $w  (f32.load (i32.add (local.get $wb) (i32.mul (local.get $k) (i32.const 4)))))
        ;; node displacement (deformed - rest)
        (local.set $px (f32.add (local.get $px)
          (f32.mul (local.get $w)
            (f32.sub
              (f32.load (i32.add (local.get $nx) (i32.mul (local.get $jx) (i32.const 4))))
              (f32.load (i32.add (local.get $rx) (i32.mul (local.get $jx) (i32.const 4))))))))
        (local.set $py (f32.add (local.get $py)
          (f32.mul (local.get $w)
            (f32.sub
              (f32.load (i32.add (local.get $ny) (i32.mul (local.get $jx) (i32.const 4))))
              (f32.load (i32.add (local.get $ry) (i32.mul (local.get $jx) (i32.const 4))))))))
        (local.set $pz (f32.add (local.get $pz)
          (f32.mul (local.get $w)
            (f32.sub
              (f32.load (i32.add (local.get $nz) (i32.mul (local.get $jx) (i32.const 4))))
              (f32.load (i32.add (local.get $rz) (i32.mul (local.get $jx) (i32.const 4))))))))
        (local.set $wsum (f32.add (local.get $wsum) (local.get $w)))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $kl)))

      (local.set $wsum (f32.max (local.get $wsum) (f32.const 0.00001)))
      ;; rest position of the vertex + the weighted node displacement
      (f32.store offset=0 (i32.add (local.get $dst) (local.get $vo))
        (f32.add
          (f32.load (i32.add (local.get $src) (local.get $vo)))
          (f32.div (local.get $px) (local.get $wsum))))
      (f32.store offset=4 (i32.add (local.get $dst) (local.get $vo))
        (f32.add
          (f32.load offset=4 (i32.add (local.get $src) (local.get $vo)))
          (f32.div (local.get $py) (local.get $wsum))))
      (f32.store offset=8 (i32.add (local.get $dst) (local.get $vo))
        (f32.add
          (f32.load offset=8 (i32.add (local.get $src) (local.get $vo)))
          (f32.div (local.get $pz) (local.get $wsum))))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $lp)))
  )

  ;; -------------------------------------------------------------------------
  ;; computeNormals : area weighted vertex normals from a deformed mesh
  ;;   pos    positions (AoS xyz)
  ;;   idx    index buffer (i32)
  ;;   icount number of indices
  ;;   nrm    destination normals (AoS xyz)
  ;;   vcount vertex count
  ;; -------------------------------------------------------------------------
  (func (export "computeNormals")
    (param $pos i32) (param $idx i32) (param $icount i32) (param $nrm i32) (param $vcount i32)
    (local $i i32) (local $a i32) (local $b i32) (local $c i32)
    (local $pa i32) (local $pb i32) (local $pc i32)
    (local $e1x f32) (local $e1y f32) (local $e1z f32)
    (local $e2x f32) (local $e2y f32) (local $e2z f32)
    (local $nx f32) (local $ny f32) (local $nz f32) (local $l f32)

    ;; zero
    (local.set $i (i32.const 0))
    (block $zd (loop $zl
      (br_if $zd (i32.ge_u (local.get $i) (local.get $vcount)))
      (f32.store offset=0 (i32.add (local.get $nrm) (i32.mul (local.get $i) (i32.const 12))) (f32.const 0))
      (f32.store offset=4 (i32.add (local.get $nrm) (i32.mul (local.get $i) (i32.const 12))) (f32.const 0))
      (f32.store offset=8 (i32.add (local.get $nrm) (i32.mul (local.get $i) (i32.const 12))) (f32.const 0))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $zl)))

    ;; triangles
    (local.set $i (i32.const 0))
    (block $td (loop $tl
      (br_if $td (i32.ge_u (local.get $i) (local.get $icount)))
      (local.set $a (i32.load (i32.add (local.get $idx) (i32.mul (local.get $i) (i32.const 4)))))
      (local.set $b (i32.load offset=4 (i32.add (local.get $idx) (i32.mul (local.get $i) (i32.const 4)))))
      (local.set $c (i32.load offset=8 (i32.add (local.get $idx) (i32.mul (local.get $i) (i32.const 4)))))
      (local.set $pa (i32.add (local.get $pos) (i32.mul (local.get $a) (i32.const 12))))
      (local.set $pb (i32.add (local.get $pos) (i32.mul (local.get $b) (i32.const 12))))
      (local.set $pc (i32.add (local.get $pos) (i32.mul (local.get $c) (i32.const 12))))

      (local.set $e1x (f32.sub (f32.load offset=0 (local.get $pb)) (f32.load offset=0 (local.get $pa))))
      (local.set $e1y (f32.sub (f32.load offset=4 (local.get $pb)) (f32.load offset=4 (local.get $pa))))
      (local.set $e1z (f32.sub (f32.load offset=8 (local.get $pb)) (f32.load offset=8 (local.get $pa))))
      (local.set $e2x (f32.sub (f32.load offset=0 (local.get $pc)) (f32.load offset=0 (local.get $pa))))
      (local.set $e2y (f32.sub (f32.load offset=4 (local.get $pc)) (f32.load offset=4 (local.get $pa))))
      (local.set $e2z (f32.sub (f32.load offset=8 (local.get $pc)) (f32.load offset=8 (local.get $pa))))

      (local.set $nx (f32.sub (f32.mul (local.get $e1y) (local.get $e2z)) (f32.mul (local.get $e1z) (local.get $e2y))))
      (local.set $ny (f32.sub (f32.mul (local.get $e1z) (local.get $e2x)) (f32.mul (local.get $e1x) (local.get $e2z))))
      (local.set $nz (f32.sub (f32.mul (local.get $e1x) (local.get $e2y)) (f32.mul (local.get $e1y) (local.get $e2x))))

      (f32.store offset=0 (i32.add (local.get $nrm) (i32.mul (local.get $a) (i32.const 12)))
        (f32.add (f32.load offset=0 (i32.add (local.get $nrm) (i32.mul (local.get $a) (i32.const 12)))) (local.get $nx)))
      (f32.store offset=4 (i32.add (local.get $nrm) (i32.mul (local.get $a) (i32.const 12)))
        (f32.add (f32.load offset=4 (i32.add (local.get $nrm) (i32.mul (local.get $a) (i32.const 12)))) (local.get $ny)))
      (f32.store offset=8 (i32.add (local.get $nrm) (i32.mul (local.get $a) (i32.const 12)))
        (f32.add (f32.load offset=8 (i32.add (local.get $nrm) (i32.mul (local.get $a) (i32.const 12)))) (local.get $nz)))

      (f32.store offset=0 (i32.add (local.get $nrm) (i32.mul (local.get $b) (i32.const 12)))
        (f32.add (f32.load offset=0 (i32.add (local.get $nrm) (i32.mul (local.get $b) (i32.const 12)))) (local.get $nx)))
      (f32.store offset=4 (i32.add (local.get $nrm) (i32.mul (local.get $b) (i32.const 12)))
        (f32.add (f32.load offset=4 (i32.add (local.get $nrm) (i32.mul (local.get $b) (i32.const 12)))) (local.get $ny)))
      (f32.store offset=8 (i32.add (local.get $nrm) (i32.mul (local.get $b) (i32.const 12)))
        (f32.add (f32.load offset=8 (i32.add (local.get $nrm) (i32.mul (local.get $b) (i32.const 12)))) (local.get $nz)))

      (f32.store offset=0 (i32.add (local.get $nrm) (i32.mul (local.get $c) (i32.const 12)))
        (f32.add (f32.load offset=0 (i32.add (local.get $nrm) (i32.mul (local.get $c) (i32.const 12)))) (local.get $nx)))
      (f32.store offset=4 (i32.add (local.get $nrm) (i32.mul (local.get $c) (i32.const 12)))
        (f32.add (f32.load offset=4 (i32.add (local.get $nrm) (i32.mul (local.get $c) (i32.const 12)))) (local.get $ny)))
      (f32.store offset=8 (i32.add (local.get $nrm) (i32.mul (local.get $c) (i32.const 12)))
        (f32.add (f32.load offset=8 (i32.add (local.get $nrm) (i32.mul (local.get $c) (i32.const 12)))) (local.get $nz)))

      (local.set $i (i32.add (local.get $i) (i32.const 3)))
      (br $tl)))

    ;; normalise
    (local.set $i (i32.const 0))
    (block $nd (loop $nl
      (br_if $nd (i32.ge_u (local.get $i) (local.get $vcount)))
      (local.set $pa (i32.add (local.get $nrm) (i32.mul (local.get $i) (i32.const 12))))
      (local.set $nx (f32.load offset=0 (local.get $pa)))
      (local.set $ny (f32.load offset=4 (local.get $pa)))
      (local.set $nz (f32.load offset=8 (local.get $pa)))
      (local.set $l (f32.sqrt (f32.add (f32.add (f32.mul (local.get $nx) (local.get $nx)) (f32.mul (local.get $ny) (local.get $ny))) (f32.mul (local.get $nz) (local.get $nz)))))
      (local.set $l (f32.max (local.get $l) (f32.const 0.00001)))
      (f32.store offset=0 (local.get $pa) (f32.div (local.get $nx) (local.get $l)))
      (f32.store offset=4 (local.get $pa) (f32.div (local.get $ny) (local.get $l)))
      (f32.store offset=8 (local.get $pa) (f32.div (local.get $nz) (local.get $l)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $nl)))
  )

  ;; debug helpers (used by scripts/test-wasm.mjs)
  (func (export "peek") (param $p i32) (result i32) (i32.load (local.get $p)))
  (func (export "poke") (param $p i32) (param $v i32) (i32.store (local.get $p) (local.get $v)))

  ;; -------------------------------------------------------------------------
  ;; copyBlock : memcpy for f32 blocks
  ;; -------------------------------------------------------------------------
  (func (export "copyBlock")
    (param $dst i32) (param $src i32) (param $bytes i32)
    (local $i i32)
    (local.set $i (i32.const 0))
    (block $done (loop $lp
      (br_if $done (i32.ge_u (local.get $i) (local.get $bytes)))
      (i32.store8 (i32.add (local.get $dst) (local.get $i))
        (i32.load8_u (i32.add (local.get $src) (local.get $i))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $lp)))
  )
)
