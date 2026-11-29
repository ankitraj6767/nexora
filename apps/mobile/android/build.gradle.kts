allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

val newBuildDir: Directory =
    rootProject.layout.buildDirectory
        .dir("../../build")
        .get()
rootProject.layout.buildDirectory.value(newBuildDir)

subprojects {
    val newSubprojectBuildDir: Directory = newBuildDir.dir(project.name)
    project.layout.buildDirectory.value(newSubprojectBuildDir)
}
// file_picker 11.0.3 skips its Kotlin compiler on AGP 9 even when
// built-in Kotlin is disabled. Keep the pinned dependency graph and compile
// the real plugin with the KGP already resolved in settings.gradle.kts.
// Remove this workaround when file_picker can move to the fixed 12.x line.
// https://github.com/vicajilau/flutter_file_picker/issues/2200
subprojects {
    if (path == ":file_picker" && providers.gradleProperty("android.builtInKotlin").orNull == "false") {
        val filePicker = this
        pluginManager.withPlugin("com.android.library") {
            filePicker.pluginManager.apply("org.jetbrains.kotlin.android")
            filePicker.tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
                compilerOptions.jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
            }
        }
    }
}

subprojects {
    project.evaluationDependsOn(":app")
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}
