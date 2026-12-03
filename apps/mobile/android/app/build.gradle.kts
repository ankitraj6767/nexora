plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "com.nexora.nexora_mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.nexora.nexora_mobile"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    // Release signing comes from the environment, never from a file in the repository.
    // .github/workflows/mobile-release.yml decodes the upload keystore from a secret into
    // the runner's temp directory and sets these four variables; anywhere they are unset
    // (a laptop, the CI size-budget build) the release build falls back to the debug keys
    // so `flutter run --release` keeps working. Play rejects a debug-signed bundle, so the
    // fallback cannot reach a store by accident.
    val releaseKeystore = System.getenv("NEXORA_ANDROID_KEYSTORE_PATH")?.takeIf { it.isNotBlank() }
    signingConfigs {
        if (releaseKeystore != null) {
            create("release") {
                storeFile = file(releaseKeystore)
                storePassword = System.getenv("NEXORA_ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("NEXORA_ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("NEXORA_ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            signingConfig = if (releaseKeystore != null) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }
}

// Draft-PR measurement only. This must not be merged as a release setting.
// Measure the normal three-ABI APK with the unchanged 40 MiB check.
// Do not change bundle-derived packaging or any production signing.
val measureCompressedUniversalApk =
    System.getenv("GITHUB_ACTIONS") == "true" &&
        System.getenv("GITHUB_EVENT_NAME") == "pull_request" &&
        System.getenv("GITHUB_HEAD_REF") == "qa/nexora-spring-20261203"
if (measureCompressedUniversalApk) {
    check(listOf(
        "NEXORA_ANDROID_KEYSTORE_PATH", "NEXORA_ANDROID_KEYSTORE_PASSWORD",
        "NEXORA_ANDROID_KEY_ALIAS", "NEXORA_ANDROID_KEY_PASSWORD",
    ).all { System.getenv(it).isNullOrBlank() }) {
        "Draft APK size measurement requires disposable signing"
    }
    androidComponents {
        onVariants(selector().withBuildType("release")) { variant ->
            variant.packaging.jniLibs.useLegacyPackaging.set(true)
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
