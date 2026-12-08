import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Keep Android versionName & versionCode aligned with the root ../package.json version.
val pkgJsonFile = rootProject.file("../package.json")
val pkgVersionMatch = Regex(""""version"\s*:\s*"(\d+)\.(\d+)\.(\d+)"""")
    .find(if (pkgJsonFile.exists()) pkgJsonFile.readText() else "")
val verMajor = pkgVersionMatch?.groupValues?.get(1)?.toIntOrNull() ?: 1
val verMinor = pkgVersionMatch?.groupValues?.get(2)?.toIntOrNull() ?: 0
val verPatch = pkgVersionMatch?.groupValues?.get(3)?.toIntOrNull() ?: 6
val computedVersionName = if (pkgVersionMatch != null) "$verMajor.$verMinor.$verPatch" else "1.0.6"
val computedVersionCode = verMajor * 10000 + verMinor * 100 + verPatch

// Signing secrets live in android/keystore.properties or CI environment variables, never in git.
val keystoreProps = Properties().apply {
    val propsFile = rootProject.file("keystore.properties")
    if (propsFile.exists()) propsFile.inputStream().use { load(it) }
}
val resolvedStorePath = keystoreProps.getProperty("storeFile")
    ?: System.getenv("ANDROID_KEYSTORE_FILE")
    ?: "moonbeam-local.jks"
val releaseStoreFile = file(resolvedStorePath)
val resolvedStorePassword = keystoreProps.getProperty("storePassword")
    ?: System.getenv("ANDROID_KEYSTORE_PASSWORD")
val resolvedKeyAlias = keystoreProps.getProperty("keyAlias")
    ?: System.getenv("ANDROID_KEY_ALIAS")
    ?: "moonbeam"
val resolvedKeyPassword = keystoreProps.getProperty("keyPassword")
    ?: System.getenv("ANDROID_KEY_PASSWORD")
    ?: resolvedStorePassword
val hasReleaseSigning = releaseStoreFile.exists() && !resolvedStorePassword.isNullOrBlank()

android {
    namespace = "com.moonbeam.reader"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.moonbeam.reader"
        minSdk = 26
        targetSdk = 35
        versionCode = computedVersionCode
        versionName = computedVersionName
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = releaseStoreFile
                storePassword = resolvedStorePassword
                keyAlias = resolvedKeyAlias
                keyPassword = resolvedKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Fall back to debug signing on CI branches/PRs without release secrets so APKs stay installable.
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            applicationIdSuffix = ".debug"
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
}
