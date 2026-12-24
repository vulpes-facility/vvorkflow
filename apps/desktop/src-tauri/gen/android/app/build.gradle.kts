import app.cash.licensee.UnusedAction
import java.util.Properties
import org.gradle.api.artifacts.component.ModuleComponentIdentifier
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
    id("app.cash.licensee")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

val signing = listOf(
    "ANDROID_KEYSTORE_PATH",
    "ANDROID_KEYSTORE_PASSWORD",
    "ANDROID_KEY_ALIAS",
    "ANDROID_KEY_PASSWORD",
).associateWith { providers.environmentVariable(it).getOrElse("") }
val missing = signing.filterValues { it.isBlank() }.keys.toList()

val keystore = signing.getValue("ANDROID_KEYSTORE_PATH").takeIf { it.isNotBlank() }?.let { file(it) }

// Gradle configures debug and release together. Only a release needs the key.
val requireSigning = tasks.register("requireReleaseSigning") {
    val missingNames = missing
    val store = keystore
    doLast {
        if (missingNames.isNotEmpty()) {
            throw GradleException("Missing Android release signing variables: ${missingNames.joinToString()}")
        }
        if (store?.isFile != true) {
            throw GradleException("ANDROID_KEYSTORE_PATH must point to a regular file.")
        }
    }
}
androidComponents.onVariants(androidComponents.selector().withBuildType("release")) {
    it.lifecycleTasks.registerPreBuild(requireSigning)
}

android {
    compileSdk {
        version = release(37) {
            minorApiLevel = 2
        }
    }
    namespace = "io.github.vulpesfacility.vvorkflow"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "io.github.vulpesfacility.vvorkflow"
        minSdk = 24
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    signingConfigs {
        create("release") {
            enableV2Signing = true
            enableV3Signing = true
            if (missing.isEmpty()) {
                storeFile = keystore
                storePassword = signing.getValue("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = signing.getValue("ANDROID_KEY_ALIAS")
                keyPassword = signing.getValue("ANDROID_KEY_PASSWORD")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
        }
        getByName("release") {
            signingConfig = signingConfigs.getByName("release")
            optimization {
                enable = true
            }
            proguardFiles(
                *fileTree(".") {
                    include("**/*.pro")
                    exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
    }
}

rust {
    rootDirRel = "../../../"
}

// The third-party notices of the libraries in the APK
// (docs/conventions/release.md, "Third-party notices"). Licensee fails the
// build on a library whose license is not on the list of all products, and
// third-party/notices.mjs checks its report again and writes the notices.
val repository = rootDir.resolve("../../../../..").canonicalFile
licensee {
    Regex("""^\s*"([^" ]+)",""", RegexOption.MULTILINE)
        .findAll(repository.resolve("third-party/about.toml").readText())
        .forEach { allow(it.groupValues[1]) }
    unusedAction(UnusedAction.IGNORE)
}
androidComponents.onVariants { variant ->
    // The app is built for all its ABIs in one APK.
    if (variant.flavorName != "universal") return@onVariants
    val name = variant.name.replaceFirstChar { it.uppercase() }
    val profile = variant.buildType.orEmpty().replaceFirstChar { it.uppercase() }
    val resolved = variant.runtimeConfiguration.incoming.artifactView {
        componentFilter { it is ModuleComponentIdentifier }
    }.artifacts.resolvedArtifacts
    val notices = tasks.register<ThirdPartyNoticesTask>("thirdPartyNotices$name") {
        dependsOn("licenseeAndroid$name")
        report.set(layout.buildDirectory.file("reports/licensee/android$name/artifacts.json"))
        libraries.set(resolved.map { all ->
            all.map { artifact ->
                val id = artifact.id.componentIdentifier as ModuleComponentIdentifier
                "${id.group}:${id.module}:${id.version}\t${artifact.file.path}"
            }
        })
        script.set(repository.resolve("third-party/notices.mjs").path)
        list.set(layout.buildDirectory.file("intermediates/third-party-notices/$name.txt"))
        outputs.upToDateWhen { false }
    }
    // The Rust library embeds the notices of the web bundle, and the APK
    // carries them as an asset.
    tasks.named { it.startsWith("rustBuild") && it.endsWith(profile) }
        .configureEach { dependsOn(notices) }
    tasks.named { it == "merge${name}Assets" }.configureEach { dependsOn(notices) }
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
}

apply(from = file("tauri.build.gradle.kts"))
