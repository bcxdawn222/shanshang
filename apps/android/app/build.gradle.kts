plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val releaseKeystorePath = System.getenv("ANDROID_KEYSTORE_PATH")?.trim().orEmpty()
val releaseKeystorePass = System.getenv("ANDROID_KEYSTORE_PASS")?.trim().orEmpty()
val releaseKeyAlias = System.getenv("ANDROID_KEY_ALIAS")?.trim().orEmpty()
val releaseKeyPass = System.getenv("ANDROID_KEY_PASS")?.trim().orEmpty()
val hasReleaseSigning = releaseKeystorePath.isNotEmpty() &&
    releaseKeystorePass.isNotEmpty() &&
    releaseKeyAlias.isNotEmpty() &&
    releaseKeyPass.isNotEmpty()

if (!hasReleaseSigning) {
    logger.warn(
        "[shanshang-android] ANDROID_KEYSTORE_* env vars are not fully configured; " +
            "assembleRelease will output app-release-unsigned.apk."
    )
}

android {
    namespace = "top.ntylxxgc.shanshang.kiosk"
    compileSdk = 34

    defaultConfig {
        applicationId = "top.ntylxxgc.shanshang.kiosk"
        minSdk = 29
        targetSdk = 34
        versionCode = 10001
        versionName = "1.0.1"

        buildConfigField("String", "DEFAULT_KIOSK_URL", "\"https://ntylxxgc.top/mc/\"")
        buildConfigField("String", "DEFAULT_OTA_MANIFEST_URL", "\"https://ntylxxgc.top/mc/download/android/latest.json\"")
        buildConfigField("String", "INITIAL_MAINTENANCE_PIN", "\"886629\"")
        buildConfigField("int", "MIN_RECOMMENDED_WEBVIEW_MAJOR", "105")
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseKeystorePath)
                storePassword = releaseKeystorePass
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPass
            }
        }
    }

    buildTypes {
        debug {
            isDebuggable = true
            isMinifyEnabled = false
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            isDebuggable = false
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
    lint {
        abortOnError = true
        warningsAsErrors = false
        checkReleaseBuilds = false
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.9.0")
    implementation("androidx.appcompat:appcompat:1.6.1")
    implementation("androidx.webkit:webkit:1.12.1")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
