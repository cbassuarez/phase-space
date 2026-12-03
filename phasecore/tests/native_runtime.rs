#![cfg(not(target_arch = "wasm32"))]

use phasecore::{integrate_scene, SceneSpec};

#[test]
fn restored_native_backend_integrates_small_builtin_scenes() {
    for mut scene in [
        SceneSpec::default_lorenz(),
        SceneSpec::default_rossler(),
        SceneSpec::default_aizawa(),
        SceneSpec::default_thomas(),
    ] {
        scene.integrator.steps = 1000;
        scene.integrator.discard_initial = Some(10);
        let expected = scene.initial_seeds.len();
        let report = integrate_scene(scene).unwrap();
        assert_eq!(report.backend, "native-rust-rayon");
        assert!(report.threads > 0);
        assert_eq!(report.trajectories.len(), expected);
        assert!(report.points > 0);
        assert!(report
            .trajectories
            .iter()
            .all(|trajectory| !trajectory.is_empty()
                && trajectory
                    .iter()
                    .all(|point| point.iter().all(|value| value.is_finite()))));
    }
}
