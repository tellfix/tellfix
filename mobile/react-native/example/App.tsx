import { NavigationContainer, useNavigationContainerRef } from "@react-navigation/native";
import { createNativeStackNavigator, type NativeStackScreenProps } from "@react-navigation/native-stack";
import { Button, StyleSheet, Text, View } from "react-native";
import { TellfixMask, TellfixProvider, useTellfix, useTellfixScreenTracking } from "@tellfix/react-native";

type Routes = { Home: undefined; Checkout: undefined };
const Stack = createNativeStackNavigator<Routes>();
const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: "center", padding: 24, gap: 20 },
  title: { fontSize: 26, fontWeight: "600" },
  private: { padding: 16, backgroundColor: "#FFEDBB" },
});
const user = { id: "demo" };
const fields = [{ label: "Plan", value: "Pro", highlight: true }];

function Home({ navigation }: NativeStackScreenProps<Routes, "Home">) {
  const feedback = useTellfix();
  function checkout() {
    void feedback.log("Entered checkout", "info");
    navigation.navigate("Checkout");
  }
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Tellfix demo</Text>
      <Text>Reports go to the local test server.</Text>
      <Button title="Go to checkout" onPress={checkout} />
      <Button title="Send feedback" onPress={() => void feedback.open()} />
    </View>
  );
}

function Checkout() {
  const feedback = useTellfix();
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Order #108</Text>
      <TellfixMask style={styles.private}>
        <Text>Private customer details</Text>
      </TellfixMask>
      <Button title="Report a bug" onPress={() => void feedback.open("bug")} />
      <Button title="Suggest a feature" onPress={() => void feedback.open("feature")} />
    </View>
  );
}

export default function App() {
  const ref = useNavigationContainerRef<Routes>();
  useTellfixScreenTracking(ref);
  return (
    <TellfixProvider
      trail
      replaySeconds={30}
      projectKey="pk_demo"
      endpoint="http://127.0.0.1:18787/ingest"
      identity={user}
      fields={fields}
      trigger="button"
      beforeSend={(report) => {
        report.metadata.fields.push({ label: "Source", value: "Example" });
        return report;
      }}
    >
      <NavigationContainer ref={ref}>
        <Stack.Navigator>
          <Stack.Screen name="Home" component={Home} />
          <Stack.Screen name="Checkout" component={Checkout} />
        </Stack.Navigator>
      </NavigationContainer>
    </TellfixProvider>
  );
}
